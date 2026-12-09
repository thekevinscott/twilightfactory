// biome-ignore-all lint/style/noExcessiveLinesPerFile: over the limit on main since #1867; split it in its own change.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as settle } from 'node:timers/promises';
import type { AgentStateFile } from 'twilight-agent-machine';
import * as gh from 'twilight-gh';
import { type IssueInput, type IssueInputs, type IssueState, issueMachine } from 'twilight-issue-machine';
import type { Launch } from './agent-requests.js';
import { type Config, loadConfig } from './config.js';
import { agentTable } from './agent-table.js';
import { agentWorktree, branchIssue, issueBranch } from './agent-worktree.js';
import { entity } from './entity.js';
import { type GitHub, nothing } from './implementors/action.js';
import { agentStep, targetLastChange } from './implementors/agent.js';
import { ISSUE_STATE_FILE, issueAgent, issueImplementor } from './implementors/issue.js';
import { pullRequestAgentWorking } from './implementors/pull-request.js';
import { readSetting } from './settings.js';

export { issueAgentPrompt } from './issue-agent-prompt.js';

export interface IssueMachinesOptions {
  events: Pick<gh.GH, 'on'>;
  github: GitHub;
  repo: string;
  cwd: string;
  // Starts the issue's agent: requestAgent. The mod builds its prompt with issueAgentPrompt (`tf prompt`).
  launch: (issue: number) => Launch;
  // Stops it (AgentRequests.stop). Without it, STOP_AGENT only marks the state file.
  stop?: (issue: number) => void;
  onError: (error: unknown) => void;
  config?: () => Promise<Config>;
}

// One machine input, fed by pushes.
const channel = <T>() => {
  const queued: T[] = [];
  let waiting: ((result: IteratorResult<T, undefined>) => void) | undefined;
  let ended = false;
  const done = { value: undefined, done: true } as const;
  const end = () => {
    ended = true;
    waiting?.(done);
    waiting = undefined;
  };
  const values: AsyncIterableIterator<T> = {
    [Symbol.asyncIterator]: () => values,
    next: () => {
      if (queued.length > 0) {
        return Promise.resolve({ value: queued.shift() as T, done: false });
      }
      if (ended) {
        return Promise.resolve(done);
      }
      return new Promise(resolve => {
        waiting = resolve;
      });
    },
    return: () => {
      end();
      return Promise.resolve(done);
    },
  };
  const push = (value: T) => {
    if (!waiting) {
      queued.push(value);
      return;
    }
    const resolve = waiting;
    waiting = undefined;
    resolve({ value, done: false });
  };
  return { values, push, end };
};

type Channels = { [K in keyof IssueInput]: ReturnType<typeof channel<IssueInput[K]>> };

interface Tracked {
  inputs: Channels;
  state: IssueState | undefined;
  issue: gh.Issue | undefined;
  comments: { body: string; createdAt: string }[];
  // Read from GitHub once, so comments made while tf was down count; events add the rest.
  commentsRead: boolean;
  // Only a tick or the agent's end starts an agent, never an event's run, so a blocked-by link or icebox label that
  // lands seconds after the issue opens reaches the machine first (#1813).
  ticked: boolean;
  // Labeling claim is a person asking for the agent now, so it starts without waiting for a tick (#1333).
  claimed: boolean;
  // How many open issues GitHub last said block it, and when it said so, and whether an open issue the agent's
  // blocked-by.md names still blocks it. GitHub can report an issue unblocked while its blocker is open, which started a
  // second agent (#2162). A named blocker that closes after that count takes one off it, since no event on the issue
  // carries the move (#2235).
  blockedOnGitHub: number;
  blockedRead: number;
  blockedByNamed: boolean;
  namedClosed: number;
  run: () => Promise<void>;
}

const agentStateOf = (file: string) =>
  readFile(file, 'utf8').then(
    text => (JSON.parse(text) as AgentStateFile).state as string,
    () => undefined,
  );

// tf's side of the issue machine: one machine per issue, its inputs from GitHub's events and the issue's worktree.
// A new state runs its action, except an agent's start; so does `tick`, which stands for the worktree and the agent's
// process, which no event reaches.
export const issueMachines = ({
  events,
  github,
  repo,
  cwd,
  launch,
  stop: stopAgent = () => undefined,
  onError,
  config = () => loadConfig(cwd),
}: IssueMachinesOptions) => {
  const tracked = new Map<number, Tracked>();
  const epicOf = new Map<number, number>();
  // Read once per tick, shared by every issue.
  const readAutoPickup = () =>
    readSetting(cwd, 'auto-pickup', false).then(
      on => on === true,
      () => false,
    );
  let autoPickup = readAutoPickup();

  // Orders issue events, so a blocker's close can be told apart from a count GitHub reported after it.
  let order = 0;
  const closedAt = new Map<number, number>();

  const namedBlockers = async (blockedBy: string) => {
    const text = await readFile(blockedBy, 'utf8').catch(() => '');
    return [...text.matchAll(/^\s*#?(?<n>\d+)\s*$/gm)].map(({ groups }) => Number(groups?.n));
  };
  // One tf never saw open counts as closed: the first poll reads every open issue.
  const isOpen = (number: number) => tracked.get(number)?.issue?.state === 'open';
  const pushBlocked = (entry: Tracked) => {
    entry.inputs.blocked.push(entry.blockedOnGitHub > entry.namedClosed || entry.blockedByNamed);
  };

  const agent = (number: number, entry: Tracked) => async () => {
    if (entry.issue === undefined) {
      return;
    }
    if (!entry.commentsRead) {
      entry.comments = [...(await gh.datedIssueComments(github, repo, number)), ...entry.comments];
      entry.commentsRead = true;
    }
    const { title, labels } = entry.issue;
    // A broken config leaves tf on the default, merging into main, as the pull-request and train ticks do.
    const merge = (await config().catch(() => undefined))?.merge;
    const target = issueAgent({
      github,
      repo,
      cwd,
      issue: { number, title, labels },
      launch: launch(number),
      closed: () => entry.issue?.state === 'closed',
      merge,
    });
    const input = { labels, lastChange: targetLastChange(entry.comments) };
    // The issue's state stays AGENT, so nothing but the minute's tick would step it again to start the agent (#1333).
    let state = await agentStep(target, input);
    if (state === 'CREATE_WORKTREE') {
      state = await agentStep(target, input);
    }
    // A blocked agent's COMMENT linked what blocks the issue. Until GitHub's next poll reports the link, the issue counts
    // as blocked, or the next tick would start the agent at once.
    if (state === 'COMMENT' && existsSync(path.join(await agentWorktree(cwd, issueBranch(number)), path.dirname(ISSUE_STATE_FILE), 'blocked-by.md'))) {
      entry.inputs.blocked.push(true);
    }
  };

  const step = async (number: number, entry: Tracked) => {
    const { ticked } = entry;
    entry.ticked = false;
    const dir = await agentWorktree(cwd, issueBranch(number));
    const stateFile = path.join(dir, ISSUE_STATE_FILE);
    entry.inputs.worktree.push(existsSync(dir));
    const agentState = await agentStateOf(stateFile);
    entry.inputs.agentState.push(agentState);
    entry.inputs.autoPickup.push(await autoPickup);
    entry.inputs.pullRequestAgentWorking.push(await pullRequestAgentWorking(cwd, issueBranch(number)));
    // Only once COMMENT has linked it: a working agent may write the file before it ends.
    const named = agentState === 'not-started' ? await namedBlockers(path.join(path.dirname(stateFile), 'blocked-by.md')) : [];
    const blockedByNamed = named.some(isOpen);
    const namedClosed = named.filter(blocker => (closedAt.get(blocker) ?? 0) > entry.blockedRead).length;
    if (blockedByNamed !== entry.blockedByNamed || namedClosed !== entry.namedClosed) {
      entry.blockedByNamed = blockedByNamed;
      entry.namedClosed = namedClosed;
      pushBlocked(entry);
    }
    // Lets the machine take the pushes before the state is read.
    await settle();
    if (entry.state === undefined) {
      return;
    }
    const start = entry.state === 'AGENT' && (ticked || entry.claimed);
    if (start) {
      entry.claimed = false;
    }
    const actions = issueImplementor({
      github,
      repo,
      cwd,
      issue: number,
      agent: start ? agent(number, entry) : nothing,
      stopAgent: () => stopAgent(number),
    });
    await actions[entry.state]();
  };

  // Runs the issue's machine once its agent's state file says complete. Without the table, the tick still delivers.
  let stopEnds: (() => void) | undefined;
  let stopped = false;
  const rerun = (number: number) => {
    const entry = tracked.get(number);
    if (!entry) {
      return;
    }
    entry.ticked = true;
    return entry.run().catch(onError);
  };
  agentTable(cwd).then(
    ({ onEnd }) => {
      if (stopped) {
        return;
      }
      stopEnds = onEnd(({ worktree, kind }) => {
        const number = branchIssue(worktree);
        if (kind === 'agent' && number) {
          void rerun(number);
        }
      });
    },
    () => undefined,
  );

  // After the event queue drains, so an epic's sub-issues land before its first run.
  const kick = (entry: Tracked) => {
    setImmediate(() => void entry.run().catch(onError));
  };

  const track = (number: number) => {
    const known = tracked.get(number);
    if (known) {
      return known;
    }
    const inputs: Channels = {
      issue: channel(),
      labels: channel(),
      subIssues: channel(),
      worktree: channel(),
      agentState: channel(),
      autoPickup: channel(),
      blocked: channel(),
      pullRequestAgentWorking: channel(),
    };
    const entry: Tracked = {
      inputs,
      state: undefined,
      issue: undefined,
      comments: [],
      commentsRead: false,
      ticked: false,
      claimed: false,
      blockedOnGitHub: 0,
      blockedRead: 0,
      blockedByNamed: false,
      namedClosed: 0,
      run: async () => undefined,
    };
    entry.run = entity(() => step(number, entry));
    // Only an epic's sub-issues fire events.
    inputs.subIssues.push({ total: 0, open: 0 });
    tracked.set(number, entry);
    const values: IssueInputs = {
      issue: inputs.issue.values,
      labels: inputs.labels.values,
      subIssues: inputs.subIssues.values,
      worktree: inputs.worktree.values,
      agentState: inputs.agentState.values,
      autoPickup: inputs.autoPickup.values,
      blocked: inputs.blocked.values,
      pullRequestAgentWorking: inputs.pullRequestAgentWorking.values,
    };
    void (async () => {
      for await (const state of issueMachine(values)) {
        if (state === entry.state) {
          continue;
        }
        entry.state = state;
        kick(entry);
      }
    })().catch(onError);
    kick(entry);
    return entry;
  };

  const stops = [
    events.on('issues', ({ type, data }) => {
      const entry = track(data.number);
      if ((type === 'issues.labeled' || type === 'issues.unlabeled') && 'label' in data && data.label === 'claim') {
        entry.claimed = type === 'issues.labeled';
      }
      order += 1;
      if (data.state !== 'closed') {
        closedAt.delete(data.number);
      } else if (!closedAt.has(data.number)) {
        closedAt.set(data.number, order);
      }
      entry.issue = data;
      entry.inputs.issue.push(data.state);
      entry.inputs.labels.push(data.labels);
      entry.blockedOnGitHub = data.blockedBy ?? 0;
      entry.blockedRead = order;
      entry.namedClosed = 0;
      pushBlocked(entry);
    }),
    events.on('sub_issues', ({ type, data }) => {
      if (type !== 'sub_issues.sub_issue_removed') {
        epicOf.set(data.sub, data.parent);
      } else if (epicOf.get(data.sub) === data.parent) {
        epicOf.delete(data.sub);
      }
      track(data.parent).inputs.subIssues.push(data.subIssues);
    }),
    events.on('issue_comment.created', ({ data }) => {
      tracked.get(data.issue)?.comments.push(data);
    }),
  ];

  return {
    // Its parent epic is open and labeled claim. #1130 feeds it to the issue machine.
    epicClaimed: (number: number) => {
      const parent = epicOf.get(number);
      const epic = parent === undefined ? undefined : tracked.get(parent)?.issue;
      return epic?.state === 'open' && epic.labels.includes('claim');
    },
    tick: () => {
      autoPickup = readAutoPickup();
      return Promise.all(
        [...tracked.values()].map(entry => {
          entry.ticked = true;
          return entry.run().catch(onError);
        }),
      ).then(() => undefined);
    },
    stop: () => {
      stopped = true;
      stopEnds?.();
      for (const stop of stops) {
        stop();
      }
      for (const { inputs } of tracked.values()) {
        for (const input of Object.values(inputs)) {
          input.end();
        }
      }
      tracked.clear();
      epicOf.clear();
      closedAt.clear();
    },
  };
};
