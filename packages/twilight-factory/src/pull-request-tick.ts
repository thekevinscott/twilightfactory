import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { type PullRequestInput, type PullRequestState, pullRequestState } from 'twilight-pull-request-machine';
import { type AgentRequests, requestAgent, resumeIf } from './agent-requests.js';
import { agentTable } from './agent-table.js';
import { agentWorktree, worktreesDir } from './agent-worktree.js';
import { type Action, type GitHub, nothing, pushed } from './implementors/action.js';
import { agentStep, agentWorking, otherAgentRunning, targetLastChange } from './implementors/agent.js';
import { ISSUE_STATE_FILE } from './implementors/issue.js';
import { PULL_REQUEST_STATE_FILE, type PullRequestRef, pullRequestImplementor, pullRequestAgent } from './implementors/pull-request.js';
import { type Config, loadConfig } from './config.js';
import { isFeeder, trainCulprits } from './train.js';
import { worktrees } from './worktrees.js';
import { baseDate, commitDate, gateVerdict, headRun, keepHeads, type PullRequestFacts } from './pull-request-facts.js';

export { addCheck, addHead, addRun, type PullRequestFacts, pullRequestFacts } from './pull-request-facts.js';

export interface OpenPullRequest extends PullRequestRef {
  url: string;
  base: string;
  headSha: string;
  autoMerge: boolean;
  labels: string[];
}

export interface Comment {
  body: string;
  createdAt: string;
  id?: number;
}

export interface PullRequestTick {
  github: GitHub;
  repo: string;
  cwd: string;
  // Without them, AGENT does nothing.
  requests?: AgentRequests;
  // Runs the pull request's machine again once its agent's state file says complete, so delivery skips the wait (#1186).
  onAgentEnd?: (number: number) => void;
  // Each pull request's comments, read once and then kept up by `addComment` from gh's events (#1387). Without it,
  // each tick reads them.
  comments?: Map<number, Comment[]>;
  // Each pull request's run, gate and commit dates, kept up from gh's events (#1402). Without it, each tick reads them.
  facts?: PullRequestFacts;
  config?: () => Promise<Config>;
  // Read once per tick over the open pull requests, and only under merge = "train".
  trainView?: () => Promise<TrainView>;
}

export interface TrainView {
  train: boolean;
  culprits: Map<number, gh.Run>;
}

// A broken config leaves tf on the default, merging into main, as the train tick does.
const trainViewOf = (tick: Pick<PullRequestTick, 'github' | 'repo' | 'cwd' | 'config'>) => async (): Promise<TrainView> => {
  const { github, repo, cwd, config = () => loadConfig(cwd) } = tick;
  if ((await config().catch(() => undefined))?.merge !== 'train') {
    return { train: false, culprits: new Map() };
  }
  // A failed read names no culprit this tick, so conflicts and comments still get their agents.
  const culprits = await trainCulprits({ cwd, github, repo }).catch((error: unknown) => {
    if (gh.isRateLimit(error)) {
      throw error;
    }
    return new Map<number, gh.Run>();
  });
  return { train: true, culprits };
};

const once = <T>(read: () => Promise<T>) => {
  let started: Promise<T> | undefined;
  return () => {
    started ??= read();
    return started;
  };
};

export const openPullRequests = (github: GitHub, repo: string): Promise<OpenPullRequest[]> => gh.openPulls(github, repo);

// A bot that comments after each push would otherwise restart the agent after every delivery (#799).
export const comments = async (github: GitHub, repo: string, number: number): Promise<Comment[]> =>
  (await gh.pullRequestComments(github, repo, number)).filter(({ bot }) => !bot).map(({ id, body, createdAt }) => ({ id, body, createdAt }));

// A comment from gh's `issue_comment.created`, on a pull request whose comments were read. One not yet read gets it
// from that read.
export const addComment = (known: Map<number, Comment[]>, { issue, id, body, createdAt, bot }: gh.IssueComment) => {
  const list = known.get(issue);
  if (bot || !list || list.some(comment => comment.id === id)) {
    return;
  }
  list.push({ id, body, createdAt });
};

const knownComments = async ({ github, repo, comments: known }: Pick<PullRequestTick, 'github' | 'repo' | 'comments'>, number: number) => {
  const cached = known?.get(number);
  if (cached) {
    return cached;
  }
  const read = await comments(github, repo, number);
  known?.set(number, read);
  return read;
};

const latest = (times: string[]) => times.toSorted((a, b) => Date.parse(a) - Date.parse(b)).at(-1);

const headPushed = (github: GitHub, repo: string, pr: OpenPullRequest, facts?: PullRequestFacts) => commitDate(github, repo, pr.headSha, facts);

const tfCommented = (all: Comment[]) => latest(all.filter(comment => targetLastChange([comment]) === undefined).map(({ createdAt }) => createdAt));

// tf last acted at its latest comment or push; the head commit's date stands for the push.
const newComments = async (tick: Pick<PullRequestTick, 'github' | 'repo' | 'comments' | 'facts'>, pr: OpenPullRequest) => {
  const { github, repo } = tick;
  const all = await knownComments(tick, pr.number);
  const others = targetLastChange(all);
  const tf = tfCommented(all);
  if (others === undefined || (tf !== undefined && Date.parse(tf) >= Date.parse(others))) {
    return false;
  }
  const pushedAt = await headPushed(github, repo, pr, tick.facts);
  return pushedAt === undefined || Date.parse(others) > Date.parse(pushedAt);
};

// Start an agent only once the gate has judged the run, or it starts before the verdict (#1200).
const gateHolds = async (github: GitHub, repo: string, pr: OpenPullRequest, runEnded: string, facts?: PullRequestFacts) => {
  const verdict = await gateVerdict(github, repo, pr.headSha, facts);
  return verdict?.conclusion === 'failure' && Date.parse(verdict.completedAt) > Date.parse(runEnded);
};

// Same rule as main: only a failure or a job timeout counts, and a run still going does not. It must also have finished
// after tf last acted, the rule newComments uses, or an agent that gave up with a comment restarts on the same run (#974).
export const ownTestsFailed = async (github: GitHub, repo: string, pr: OpenPullRequest, known?: Map<number, Comment[]>, facts?: PullRequestFacts) => {
  if (!pr.labels.includes(gh.RUN_CI_LABEL)) {
    return false;
  }
  const run = await headRun(github, repo, pr.headSha, facts);
  if (run?.status !== 'completed' || (run.conclusion !== 'failure' && run.conclusion !== 'timed_out')) {
    return false;
  }
  const all = await knownComments({ github, repo, comments: known }, pr.number);
  const acted = latest([tfCommented(all), await headPushed(github, repo, pr, facts)].filter(at => at !== undefined));
  if (acted !== undefined && Date.parse(run.updatedAt) <= Date.parse(acted)) {
    return false;
  }
  return gateHolds(github, repo, pr, run.updatedAt, facts);
};

// The failed train run that named it the culprit, when that run ended after tf last acted on it, as ownTestsFailed
// counts its own run.
const culpritRun = async (
  tick: Pick<PullRequestTick, 'github' | 'repo' | 'comments' | 'facts'>,
  pr: OpenPullRequest,
  view: TrainView,
): Promise<gh.Run | undefined> => {
  const run = view.culprits.get(pr.number);
  if (run?.updatedAt === undefined) {
    return;
  }
  const all = await knownComments(tick, pr.number);
  const acted = latest([tfCommented(all), await headPushed(tick.github, tick.repo, pr, tick.facts)].filter(at => at !== undefined));
  return acted === undefined || Date.parse(run.updatedAt) > Date.parse(acted) ? run : undefined;
};

const prAgentWorking = (cwd: string, pr: OpenPullRequest) =>
  agentWorking({ cwd, branch: pr.head, from: pr.head, stateFile: PULL_REQUEST_STATE_FILE, delivered: dir => pushed(dir, pr.head) });

type Conflicted = () => Promise<boolean>;
type Stuck = () => Promise<boolean>;
type MergeStates = () => ReturnType<typeof gh.mergeStates>;

const mergeStatesOnce = (github: GitHub, repo: string): MergeStates => once(() => gh.mergeStates(github, repo));

const conflictingIn =
  (states: MergeStates, number: number): Conflicted =>
  async () =>
    (await states()).conflicting.has(number);

// Only a pull request GitHub blocks costs the details query, which says whether its required checks pass and since when.
const stuck = async (github: GitHub, repo: string, number: number) => (await gh.pullRequestDetails(github, repo, [number])).some(detail => gh.isStuck(detail));

const stuckIn =
  (github: GitHub, repo: string, states: MergeStates, number: number): Stuck =>
  async () =>
    (await states()).blocked.has(number) && (await stuck(github, repo, number));

// Read in the machine's order and only as far as it looks, which spares GitHub's rate limit.
export const pullRequestInput = async (
  tick: Pick<PullRequestTick, 'github' | 'repo' | 'cwd' | 'comments' | 'facts' | 'config' | 'trainView'>,
  pr: OpenPullRequest,
  isConflicted?: Conflicted,
  isStuck?: Stuck,
): Promise<PullRequestInput> => {
  const { github, repo, cwd } = tick;
  const state = once(() => gh.mergeableState(github, repo, pr.number));
  const conflicted = isConflicted ?? (async () => (await state()) === 'dirty');
  const blocked = isStuck ?? (async () => (await state()) === 'blocked' && (await stuck(github, repo, pr.number)));
  // A draft counts as auto-merge off, so SET_TO_AUTOMERGE marks it ready (#1233).
  const autoMerge = pr.autoMerge && !pr.draft;
  const issueAgentWorking = await otherAgentRunning(cwd, pr.head, ISSUE_STATE_FILE);
  const view = await (tick.trainView ?? trainViewOf(tick))();
  const feeder = view.train && isFeeder(pr);
  const none = { autoMerge, conflicted: false, newComments: false, ownTestsFailed: false, culprit: false, stuck: false, issueAgentWorking, feeder };
  if (await prAgentWorking(cwd, pr)) {
    return { ...none, agentWorking: true };
  }
  if (await conflicted()) {
    return { ...none, agentWorking: false, conflicted: true };
  }
  if (await newComments(tick, pr)) {
    return { ...none, agentWorking: false, newComments: true };
  }
  if (await ownTestsFailed(github, repo, pr, tick.comments, tick.facts)) {
    return { ...none, agentWorking: false, ownTestsFailed: true };
  }
  if (await culpritRun(tick, pr, view)) {
    return { ...none, agentWorking: false, culprit: true };
  }
  return { ...none, agentWorking: false, stuck: autoMerge && (await blocked()) };
};

const baseLastCommit = (github: GitHub, repo: string, pr: OpenPullRequest, facts?: PullRequestFacts) => baseDate(github, repo, pr.base, facts);

// A finished agent's merge can fail, as when a hook refused its commit, while main stands still for hours. So while the
// PR conflicts, the backoff ending after its agent finished with nothing counts as a change too, doubling with each try
// so a PR that can't be resolved isn't commented on every half hour (#1865).
const RETRY_MS = 30 * 60 * 1000;
const MAX_RETRY_MS = 8 * 60 * 60 * 1000;

const retryDue = async (cwd: string, pr: OpenPullRequest) => {
  const file = path.join(await agentWorktree(cwd, pr.head), PULL_REQUEST_STATE_FILE);
  const [info, state] = await Promise.all([
    stat(file).catch(() => undefined),
    readFile(file, 'utf8').then(
      text => JSON.parse(text) as { state?: string; tries?: number; finished?: boolean },
      () => undefined,
    ),
  ]);
  if (!info || state?.state !== 'complete' || !state.finished) {
    return;
  }
  const at = info.mtimeMs + Math.min(RETRY_MS * 2 ** Math.max(0, (state.tries ?? 1) - 1), MAX_RETRY_MS);
  return at <= Date.now() ? new Date(at).toISOString() : undefined;
};

// One step of the agent machine with the PR's parameters. While the PR conflicts, its base moving counts as a change,
// or a finished agent that changed nothing never runs again (#850).
const agentOf = (tick: PullRequestTick, pr: OpenPullRequest, conflicting: boolean, culprit: boolean): Action => {
  const { github, repo, cwd, requests, comments: known } = tick;
  if (!requests) {
    return nothing;
  }
  return async () => {
    const all = await knownComments(tick, pr.number);
    // A culprit verdict asks for a run, though no comment came (#1805).
    const named = culprit && tick.trainView ? (await culpritRun(tick, pr, await tick.trainView()))?.updatedAt : undefined;
    const changes = [
      targetLastChange(all),
      conflicting ? await baseLastCommit(github, repo, pr, tick.facts) : undefined,
      conflicting ? await retryDue(cwd, pr) : undefined,
      named,
    ].filter(at => at !== undefined);
    const launch = requestAgent(requests, { kind: 'pr', number: pr.number, ...resumeIf(pr.labels.includes(gh.RUN_CI_LABEL)) });
    const target = pullRequestAgent({ github, repo, cwd, pr, launch, runCi: pr.labels.includes(gh.RUN_CI_LABEL) });
    const state = await agentStep(target, { lastChange: latest(changes) });
    // tf's own comment counts as acting before its event arrives, so the next tick reads the comments again.
    if (state === 'COMMENT') {
      known?.delete(pr.number);
    }
  };
};

// One listener on each checkout's agent table, with each pull request it has ticked by head branch.
const endWatches = new Map<string, { heads: Map<string, number>; stop: Promise<() => void> }>();

// Without the table, the tick still delivers.
const watchEnd = async ({ cwd, onAgentEnd }: PullRequestTick, pr: OpenPullRequest) => {
  if (!onAgentEnd) {
    return;
  }
  let watch = endWatches.get(cwd);
  if (!watch) {
    const heads = new Map<string, number>();
    const stop = agentTable(cwd).then(({ onEnd }) =>
      onEnd(({ worktree, kind }) => {
        const number = heads.get(worktree);
        if (kind === 'pr' && number !== undefined) {
          onAgentEnd(number);
        }
      }),
    );
    const started = { heads, stop };
    watch = started;
    endWatches.set(cwd, started);
    stop.catch(() => {
      if (endWatches.get(cwd) === started) {
        endWatches.delete(cwd);
      }
    });
  }
  watch.heads.set(pr.head, pr.number);
  await watch.stop.catch(() => undefined);
};

export const stopAgentEndWatches = () => {
  for (const { stop } of endWatches.values()) {
    void stop.then(
      unwatch => unwatch(),
      () => undefined,
    );
  }
  endWatches.clear();
};

export const tickPullRequest = async (given: PullRequestTick, pr: OpenPullRequest, isConflicted?: Conflicted, isStuck?: Stuck) => {
  const tick = { ...given, trainView: given.trainView ?? once(trainViewOf(given)) };
  const { github, repo } = tick;
  const input = await pullRequestInput(tick, pr, isConflicted, isStuck);
  const state = pullRequestState(input);
  await pullRequestImplementor({ github, repo, pr, agent: agentOf(tick, pr, input.conflicted, input.culprit) })[state]();
  await watchEnd(tick, pr);
  return state;
};

// An event says only that the pull request changed. It is taken from the open list, which the hub polls anyway, rather
// than read alone: that read's ETag never holds (#1139). A closed one has no machine to run.
export const tickPullRequestNumber = async (tick: PullRequestTick, number: number) => {
  const pr = (await openPullRequests(tick.github, tick.repo)).find(open => open.number === number);
  if (!pr) {
    return;
  }
  const states = mergeStatesOnce(tick.github, tick.repo);
  return tickPullRequest(tick, pr, conflictingIn(states, number), stuckIn(tick.github, tick.repo, states, number));
};

// A merged or closed pull request leaves the open list, so an agent still working for it is found by its worktree's
// state file. Only such a worktree costs a read, of its branch's pull requests, and once stopped it costs none (#1836).
const closedWithAgent = async (cwd: string, open: OpenPullRequest[]) => {
  const heads = new Set(open.map(({ head }) => head));
  const found: string[] = [];
  const root = await worktreesDir(cwd);
  const all = await worktrees(cwd);
  for (const { path: dir, branch } of all) {
    if (branch === undefined || heads.has(branch) || dir !== path.join(root, branch)) {
      continue;
    }
    if (await otherAgentRunning(cwd, branch, PULL_REQUEST_STATE_FILE)) {
      found.push(branch);
    }
  }
  return found;
};

const closedOn = async (github: GitHub, repo: string, branch: string) =>
  (await gh.branchPullRequests(github, repo, branch)).filter(({ closed }) => closed).toSorted((a, b) => b.number - a.number)[0];

const closedInput: PullRequestInput = {
  agentWorking: true,
  autoMerge: false,
  conflicted: false,
  newComments: false,
  ownTestsFailed: false,
  culprit: false,
  stuck: false,
  issueAgentWorking: false,
  closed: true,
};

// Without agent requests from the host, tf runs no agents, so it has none to stop.
const tickClosedPullRequests = async (tick: PullRequestTick, open: OpenPullRequest[], onError: (number: number, error: unknown) => void) => {
  const { github, repo, cwd, requests } = tick;
  if (!requests) {
    return;
  }
  const branches = await closedWithAgent(cwd, open);
  for (const branch of branches) {
    const closed = await closedOn(github, repo, branch);
    if (!closed) {
      continue;
    }
    const pr = { number: closed.number, nodeId: '', draft: closed.draft, head: branch };
    await pullRequestImplementor({ github, repo, pr, agent: nothing, stopAgent: requests.stop, cwd })
      [pullRequestState(closedInput)]()
      .catch((error: unknown) => {
        onError(pr.number, error);
      });
  }
};

// Which open pull requests conflict and which GitHub blocks come from one query, asked only once a machine looks at them.
// Only the blocked ones cost the details query.
export const tickPullRequests = async (given: PullRequestTick, onError: (number: number, error: unknown) => void) => {
  const tick = { ...given, trainView: given.trainView ?? once(trainViewOf(given)) };
  const open = await openPullRequests(tick.github, tick.repo);
  const known = tick.comments ?? new Map<number, Comment[]>();
  for (const number of known.keys()) {
    if (open.every(pr => pr.number !== number)) {
      known.delete(number);
    }
  }
  if (tick.facts) {
    keepHeads(
      tick.facts,
      open.map(({ headSha }) => headSha),
    );
  }
  const states = mergeStatesOnce(tick.github, tick.repo);
  const details = once(async () => gh.pullRequestDetails(tick.github, tick.repo, [...(await states()).blocked]));
  const stuckOne = (number: number) => async () =>
    (await states()).blocked.has(number) && (await details()).some(detail => detail.number === number && gh.isStuck(detail));
  const ticked: [number, PullRequestState][] = [];
  await tickClosedPullRequests(tick, open, onError);
  for (const pr of open) {
    await tickPullRequest(tick, pr, conflictingIn(states, pr.number), stuckOne(pr.number)).then(
      state => {
        ticked.push([pr.number, state]);
      },
      (error: unknown) => {
        if (gh.isRateLimit(error)) {
          throw error;
        }
        onError(pr.number, error);
      },
    );
  }
  return ticked;
};
