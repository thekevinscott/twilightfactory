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
import { agentStep, otherAgentRunning, targetLastChange } from './implementors/agent.js';
import { ISSUE_STATE_FILE, issueAgent, issueImplementor } from './implementors/issue.js';
import { PULL_REQUEST_STATE_FILE } from './implementors/pull-request.js';
import { FIXER, FIXER_BRIEF, REINSTALL } from './pull-request-agent.js';
import { readSetting } from './settings.js';

export interface IssueMachinesOptions {
  events: Pick<gh.GH, 'on'>;
  github: GitHub;
  repo: string;
  cwd: string;
  // Starts the issue's agent: requestAgent. The mod builds its prompt with issueAgentPrompt (`tf prompt`).
  launch: (issue: number, labels: readonly string[]) => Launch;
  // Stops it (AgentRequests.stop). Without it, STOP_AGENT only marks the state file.
  stop?: (issue: number) => void;
  onError: (error: unknown) => void;
  config?: () => Promise<Config>;
}

// The tf-worker agent has no GitHub access (packages/twilight-factory/mod/worker/tf-worker.md), so its task carries the issue and its comments.
export const issueAgentPrompt = async (github: GitHub, repo: string, issue: number) => {
  const data = await gh.issueThread(github, repo, issue);
  const thread = (list: gh.ThreadComment[]) => list.map(({ body, createdAt }) => [`--- ${createdAt}`, body].join('\n')).join('\n\n') || '(none)';
  // A fresh attempt after Kevin closed a PR unmerged starts from what he said there (#1115).
  const rejected = data.rejected.map(pr => [`--- ${pr.url}`, '', 'Its comments, oldest first:', '', thread(pr.comments)].join('\n'));
  const rejections =
    rejected.length === 0
      ? []
      : [
          '',
          'These pull requests for the issue were closed without merging. Their commits are not on your branch and must not come back; take what was said on them into account:',
          '',
          ...rejected,
        ];
  return [
    ...(data.red ? [FIXER, ''] : []),
    `Work on issue #${issue}: ${data.title} (https://github.com/${repo}/issues/${issue})`,
    '',
    `You are in the issue's worktree, on branch \`${issueBranch(issue)}\`. Commit your work there; tf pushes it and opens the pull request.`,
    `If \`origin/${issueBranch(issue)}\` exists, run \`git fetch origin\` and merge it in first: \`git merge origin/${issueBranch(issue)}\`. Resolve any conflict so both sides keep their changes. ${REINSTALL}`,
    `Nobody will answer a question. When you hit one, decide yourself: pick the simplest choice that fits, and commit. Flag the decision with a \`.tf/review/{hash}/comment.toml\` file from AGENTS.md (\`level\` 0 most important to 4 least), committed with the change, with one line on why. Set \`source = "issue #${issue}"\` and \`created\` to the time you write it.`,
    ...(data.red
      ? []
      : [
          'tf never posts on the issue for you. When there is nothing to change, commit only a review file that says why, with `target = "pr"`; its pull request closes the issue when it merges.',
        ]),
    `If the issue can't be done until another lands, write the other issue as \`#N\`, one per line if several, to \`${path.join(path.dirname(ISSUE_STATE_FILE), 'blocked-by.md')}\` and finish without committing; when no issue covers it yet, write a title line and a body there instead, and tf files it. tf links it as blocking this issue, keeps this one open and starts a new agent once nothing blocks it.`,
    'Finish with commits or a blocker: an agent that ends with neither is started again.',
    "Give your first commit message a body of one or two plain sentences on what changed and why, without restating the title. tf opens the pull request's body with it.",
    "Decisions: before you finish, check your change against Kevin's decisions: the issue, the AGENTS.md rules and the machine READMEs. Your hand-back and your first commit's body, before `Red:`, each need a `Decisions:` section that names every decision the change touches and says whether it keeps or overrides it. An override needs a review file at `level = 0` with one line on why. When it touches none, write `None`.",
    "Red/green: your first commit holds only the new or changed spec. Run only that spec, watch it fail on its assertion (not a setup or import error), and end that commit's body with a `Red:` section that names the spec and quotes the failure. Commit the fix after it, and don't run the spec again: the hourly run on main is the green check. For work with no behaviour to test, say why in one line under `Red:` instead. For any other spec you run, prefer `tf test`, which runs it on GitHub Actions with the same args, to a local run.",
    ...(data.red ? [`Main's tests run failed; the issue below has its failures. Fix them forward. ${FIXER_BRIEF}`] : []),
    '',
    'The issue:',
    '',
    data.body,
    '',
    'Its comments, oldest first:',
    '',
    thread(data.comments),
    ...rejections,
  ].join('\n');
};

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
      launch: launch(number, labels),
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
    entry.inputs.agentState.push(await agentStateOf(stateFile));
    entry.inputs.autoPickup.push(await autoPickup);
    entry.inputs.pullRequestAgentWorking.push(await otherAgentRunning(cwd, issueBranch(number), PULL_REQUEST_STATE_FILE));
    // Lets the machine take the pushes before the state is read.
    await settle();
    if (entry.state === undefined) {
      return;
    }
    const actions = issueImplementor({
      github,
      repo,
      cwd,
      issue: number,
      agent: entry.state === 'AGENT' && ticked ? agent(number, entry) : nothing,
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
    const entry: Tracked = { inputs, state: undefined, issue: undefined, comments: [], commentsRead: false, ticked: false, run: async () => undefined };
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
    events.on('issues', ({ data }) => {
      const entry = track(data.number);
      entry.issue = data;
      entry.inputs.issue.push(data.state);
      entry.inputs.labels.push(data.labels);
      entry.inputs.blocked.push((data.blockedBy ?? 0) > 0);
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
    },
  };
};
