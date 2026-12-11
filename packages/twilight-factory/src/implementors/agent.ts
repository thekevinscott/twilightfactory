import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { type AgentState, type AgentStateFile, agentState } from 'twilight-agent-machine';
import * as gh from 'twilight-gh';
import type { Implementor } from 'twilight-state-machine';
import { agentWorktree, ensureWorktree } from '../agent-worktree.js';
import { loadConfig } from '../config.js';
import { decided } from '../machine-states.js';
import { type Launch, processAlive } from '../agent-requests.js';
import { type Action, type GitHub, git, MergeConflict, nothing, pushed } from './action.js';
import { parseReport } from '../reported-issues.js';
import { PushRefused } from './push-refused.js';
import { agentKey, holdMachine } from '../machine-held.js';

const COMMENT_MARKER = '<!-- tf:agent-comment -->';
// Starts, counting the first, after which a push that still conflicts or is refused drops the agent's commits for the
// remote branch and restarts it to redo them on top; after twice as many tf stops restarting it. Never asks Kevin
// (#1042, #1271).
export const MAX_CONFLICT_TRIES = 3;

// The parameters the issue, pull request and scheduled machines enter the agent machine with (agent/README.md).
export interface AgentTarget {
  github: GitHub;
  repo: string;
  cwd: string;
  // The issue or pull request the agent works for; none for a scheduled agent.
  number: number | undefined;
  // The worktree is .worktrees/<branch>; a new branch starts from origin/<from>.
  branch: string;
  from: string;
  // A new branch starts from this commit instead, as a fixer from the commit main failed on (#2464).
  start?: string;
  // Relative to the worktree.
  stateFile: string;
  // Asks the Claude Code mod for the agent, which keeps the state file (requestAgent).
  launch: Launch;
  // The target went on hold after tf decided to start its agent, as an issue labeled icebox mid-start (#2240).
  held?: () => boolean;
  deliver: (dir: string) => Promise<void>;
  delivered: (dir: string) => Promise<boolean>;
  keepStateFile: boolean;
  // COMMENT posts nothing: it links the agent's blocker, or starts the agent again, as an issue never rests (#1463).
  restarts?: boolean;
  // The issue a blocker is linked on, when not `number`: a fix PR's blocker holds the issue it fixes (#1663).
  blockedOn?: number;
  // COMMENT for a target with nothing to post on: a scheduled agent files the issues it reported instead.
  comment?: (dir: string) => Promise<void>;
}

// A setup that fails still starts the agent, which can install by hand.
const setUpWorktree = async (cwd: string, dir: string) => {
  const command = (await loadConfig(cwd).catch(() => undefined))?.worktree_setup;
  if (command) {
    await promisify(execFile)('sh', ['-c', command], { cwd: dir, maxBuffer: 64 * 1024 * 1024 }).catch(() => undefined);
  }
};

const readState = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown> & { tries?: number };

const writeState = async (file: string, state: object) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(state)}\n`);
};

// A branch never pushed, as when its first push is refused, has no origin/<branch> to go back to.
const resetTo = async (dir: string, { branch, from }: AgentTarget) =>
  (await git(dir, 'rev-parse', '-q', '--verify', `refs/remotes/origin/${branch}`).catch(() => undefined)) ? `origin/${branch}` : `origin/${from}`;

// An issue's agent and its pull request's share a worktree, and both machines can start theirs in one tick. Starts there
// run one at a time, and one finds the other's agent working first (#1499). Held only until the launch returns.
const starting = new Map<string, Promise<void>>();

const oneStartAt = (dir: string, start: () => Promise<void>) => {
  const run = (starting.get(dir) ?? Promise.resolve()).then(start);
  const settled = run.catch(() => undefined);
  starting.set(dir, settled);
  void settled.then(() => {
    if (starting.get(dir) === settled) {
      starting.delete(dir);
    }
  });
  return run;
};

const anotherWorking = async (dir: string, own: string) => {
  const kinds = await readdir(path.join(dir, '.state')).catch(() => []);
  const others = kinds.map(kind => path.join(dir, '.state', kind, 'agent.json')).filter(file => file !== own);
  return (await Promise.all(others.map(readStateFile))).some(file => file?.state === 'working');
};

// `seen` is the time of the target's latest change, which the mod records for the next "Target changed?".
export const agentImplementor = (target: AgentTarget, seen?: string): Implementor<AgentState, Action> => {
  const { github, repo, number } = target;
  const where = async () => {
    const dir = await agentWorktree(target.cwd, target.branch);
    const stateFile = path.join(dir, target.stateFile);
    return { dir, stateFile, comment: path.join(path.dirname(stateFile), 'comment.md'), blocker: path.join(path.dirname(stateFile), 'blocked-by.md') };
  };
  const finish = async (stateFile: string) => {
    await writeState(stateFile, { ...(await readState(stateFile).catch(() => ({}))), finished: true });
  };
  // One `#N` per line names open issues (#1758); anything else is one to file: its first line the title, the rest the body.
  const blockerIds = async (text: string) => {
    const named = text
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => /^#?(?<n>\d+)$/.exec(line)?.groups?.n);
    if (named.every(n => n !== undefined)) {
      return Promise.all(named.map(n => gh.issueId(github, repo, Number(n))));
    }
    return [(await gh.createIssue(github, repo, parseReport(text))).id];
  };
  const retry = async (dir: string, stateFile: string, error: MergeConflict | PushRefused) => {
    const { refused: _, ...state } = await readState(stateFile);
    const tries = state.tries ?? 0;
    if (tries >= MAX_CONFLICT_TRIES) {
      await git(dir, 'reset', '-q', '--hard', await resetTo(dir, target));
    }
    const reason = error instanceof PushRefused ? { refused: error.message } : {};
    if (tries < 2 * MAX_CONFLICT_TRIES) {
      await writeState(stateFile, { ...state, ...reason, state: 'not-started' });
    }
    // The reset left nothing to deliver, so unless finished the next tick would COMMENT.
    else {
      await finish(stateFile);
    }
  };
  // Counted before the launch, so the mod's own writes come after it.
  const start = async (dir: string, stateFile: string, comment: string, blocker: string) => {
    await rm(comment, { force: true });
    await rm(blocker, { force: true });
    // An agent with nothing committed has nothing to lose by catching up, so one claimed again long after starts
    // from today's base (#1164). A fixer stays on the commit main failed on (#2464).
    await git(dir, 'fetch', '-q', 'origin', target.from).catch(() => undefined);
    const ahead = await git(dir, 'rev-list', '--count', `origin/${target.from}..HEAD`).catch(() => 'unknown');
    if (ahead === '0' && target.start === undefined) {
      const before = await git(dir, 'rev-parse', 'HEAD').catch(() => undefined);
      await git(dir, 'merge', '-q', '--ff-only', `origin/${target.from}`).catch(() => undefined);
      // The new base can add a dependency (#1426).
      if ((await git(dir, 'rev-parse', 'HEAD').catch(() => undefined)) !== before) {
        await setUpWorktree(target.cwd, dir);
      }
    }
    if (target.held?.()) {
      return;
    }
    const { finished: _, ...state } = await readState(stateFile);
    await writeState(stateFile, { ...state, tries: (state.tries ?? 0) + 1 });
    await target.launch(dir, stateFile, seen);
  };
  return {
    CREATE_WORKTREE: async () => {
      const { dir, stateFile } = await where();
      await ensureWorktree(target.cwd, dir, target.branch, target.from, target.start);
      // Ignored from inside, so tf needs no entry in each repo's .gitignore.
      await mkdir(path.join(dir, '.state'), { recursive: true });
      await writeFile(path.join(dir, '.state', '.gitignore'), '*\n');
      await setUpWorktree(target.cwd, dir);
      await writeState(stateFile, { state: 'not-started', tries: 0 });
    },
    START_AGENT: async () => {
      const { dir, stateFile, comment, blocker } = await where();
      await oneStartAt(dir, async () => {
        if (!(await anotherWorking(dir, stateFile))) {
          await start(dir, stateFile, comment, blocker);
        }
      });
    },
    WAIT: nothing,
    // Finished even with no comment.md, or the machine would post again on every tick.
    COMMENT: async () => {
      const { dir, stateFile, comment, blocker } = await where();
      if (target.comment || number === undefined) {
        await target.comment?.(dir);
        await finish(stateFile);
        return;
      }
      if (!target.restarts) {
        const body = await readFile(comment, 'utf8').catch(() => 'The agent finished with no commits and nothing to say.');
        await gh.commentOnIssue(github, repo, number, [body.trim(), COMMENT_MARKER].join('\n\n'));
        await finish(stateFile);
        return;
      }
      const blockedBy = (await readFile(blocker, 'utf8').catch(() => '')).trim();
      const blockers = blockedBy === '' ? [] : await blockerIds(blockedBy);
      for (const id of blockers) {
        await gh.addBlockedBy(github, repo, target.blockedOn ?? number, id);
      }
      // A blocked issue waits, then starts its agent again; an unblocked one starts it now.
      const { finished: _, ...state } = await readState(stateFile);
      await writeState(stateFile, { ...state, state: 'not-started' });
    },
    DELIVER: async () => {
      const { dir, stateFile } = await where();
      try {
        await target.deliver(dir);
      } catch (error) {
        if (!(error instanceof MergeConflict || error instanceof PushRefused)) {
          throw error;
        }
        await retry(dir, stateFile, error);
        return;
      }
      if (!target.keepStateFile) {
        await rm(stateFile, { force: true });
        return;
      }
      // Read by the next prompt, so a delivered push leaves no stale reason.
      const state = await readState(stateFile).catch(() => undefined);
      if (state?.refused !== undefined) {
        const { refused: _, ...rest } = state;
        await writeState(stateFile, rest);
      }
    },
  };
};

// What GitHub says about the target, which the issue and pull request machines read already.
export interface TargetInput {
  // targetLastChange of its comments, or later still for commits pushed by others.
  lastChange: string | undefined;
}

const TF_MARKER = '<!-- tf:';

export const targetLastChange = (comments: readonly { body: string; createdAt: string }[]): string | undefined =>
  comments
    .filter(({ body }) => !body.includes(TF_MARKER))
    .map(({ createdAt }) => createdAt)
    .reduce<string | undefined>((last, at) => (last === undefined || Date.parse(at) > Date.parse(last) ? at : last), undefined);

const readStateFile = (file: string) =>
  readFile(file, 'utf8').then(
    text => JSON.parse(text) as AgentStateFile,
    () => undefined,
  );

const commitsAhead = async (dir: string, { from }: Pick<AgentTarget, 'from'>) => Number(await git(dir, 'rev-list', '--count', `origin/${from}..HEAD`)) > 0;

// An issue's pushed branch now on origin/<from> has merged, so it delivered, though the close event can lag (#1382). A
// pull request's branch is its own base, and a merged scheduled run still files its reports by COMMENT.
const merged = async (dir: string, { number, branch, from }: Pick<AgentTarget, 'number' | 'branch' | 'from'>) =>
  number !== undefined && branch !== from && (await pushed(dir, branch));

// Named as tf names the subagent: `issue #N`, `pr #N`, or a scheduled agent's branch.
const agentId = ({ number, branch, stateFile }: AgentTarget) =>
  number === undefined ? branch : `${stateFile.startsWith('.state/pr/') ? 'pr' : 'issue'} #${number}`;

// One tick of the agent machine with the parent's parameters: reads the rest of its inputs from the worktree, the state
// file and the OS, then acts on the state. Resolves with the state it acted on.
export const agentStep = async (target: AgentTarget, { lastChange }: TargetInput): Promise<AgentState> => {
  const dir = await agentWorktree(target.cwd, target.branch);
  const stateFile = await readStateFile(path.join(dir, target.stateFile));
  const alive = processAlive(stateFile?.pid);
  const ahead = stateFile?.state === 'complete' && (await commitsAhead(dir, target));
  const landed = stateFile?.state === 'complete' && !ahead && (await merged(dir, target));
  const input = {
    stateFile,
    alive,
    lastChange,
    hasCommits: ahead || landed,
    // Only asked when it matters, as the issue's check reads GitHub.
    delivered: landed || (ahead && (await target.delivered(dir))),
    restartBeforeDelivery: target.restarts,
  };
  const state = agentState(input);
  decided('agent', agentId(target), state, input);
  holdMachine(agentKey(target.stateFile, target.number), state, input);
  await agentImplementor(target, lastChange)[state]();
  return state;
};

// The other agent in a shared worktree, an issue's or its pull request's, is running there (#1489).
export const otherAgentRunning = async (cwd: string, branch: string, stateFile: string) =>
  (await readStateFile(path.join(await agentWorktree(cwd, branch), stateFile)))?.state === 'working';

// From its start until it has delivered or commented. A complete agent still counts while DELIVER or COMMENT is due,
// so its parent keeps entering the agent machine until it has.
export const agentWorking = async (target: Pick<AgentTarget, 'cwd' | 'branch' | 'from' | 'stateFile' | 'delivered'>) => {
  const dir = await agentWorktree(target.cwd, target.branch);
  const stateFile = await readStateFile(path.join(dir, target.stateFile));
  if (stateFile === undefined) {
    return false;
  }
  if (stateFile.state === 'not-started') {
    return stateFile.tries > 0;
  }
  if (stateFile.state === 'working') {
    return true;
  }
  if (stateFile.finished) {
    return false;
  }
  const hasCommits = await commitsAhead(dir, target);
  return !(hasCommits && (await target.delivered(dir)));
};
