import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { type PullRequestInput, type PullRequestState, pullRequestState } from 'twilight-pull-request-machine';
import { type AgentRequests, requestAgent } from './agent-requests.js';
import { agentWorktree } from './agent-worktree.js';
import { decided, forgetAll } from './machine-states.js';
import { type StoredMergeStates, storedMergeStates } from './merge-states.js';
import { watchEnd } from './agent-end-watches.js';
import { stopClosedAgents } from './closed-pull-requests.js';
import { type Action, type GitHub, nothing } from './implementors/action.js';
import { agentStep, otherAgentRunning, targetLastChange } from './implementors/agent.js';
import { ISSUE_STATE_FILE } from './implementors/issue.js';
import {
  PULL_REQUEST_STATE_FILE,
  type PullRequestRef,
  pullRequestAgentWorking,
  pullRequestImplementor,
  pullRequestAgent,
} from './implementors/pull-request.js';
import type { Config } from './config.js';
import { isFeeder, isTrain } from './train-refs.js';
import { baseDate, keepHeads, type PullRequestFacts } from './pull-request-facts.js';
import { knownComments, latest, newComments } from './pull-request-comments.js';
import { culpritRun, type TrainView, trainViewOf } from './pull-request-train.js';

export { addComment, comments } from './pull-request-comments.js';
export type { TrainView } from './pull-request-train.js';
export { stopAgentEndWatches } from './agent-end-watches.js';
export { addHead, type PullRequestFacts, pullRequestFacts } from './pull-request-facts.js';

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
  // Hears that the pull request's agent end is watched, so a spec can end its agent knowing tf will see it (#3681).
  onEndWatched?: (number: number) => void;
  // Each pull request's comments, read once and then kept up by `addComment` from gh's events (#1387). Without it,
  // each tick reads them.
  comments?: Map<number, Comment[]>;
  // Each pull request's commit dates, kept up from gh's events (#1402). Without it, each tick reads them.
  facts?: PullRequestFacts;
  config?: () => Promise<Config>;
  // Read once per tick over the open pull requests, and only under merge = "train".
  trainView?: () => Promise<TrainView>;
}

const once = <T>(read: () => Promise<T>) => {
  let started: Promise<T> | undefined;
  return () => {
    started ??= read();
    return started;
  };
};

export const openPullRequests = (github: GitHub, repo: string): Promise<OpenPullRequest[]> => gh.openPulls(github, repo);

type Conflicted = () => Promise<boolean>;
type Stuck = () => Promise<boolean>;
type MergeStates = () => Promise<StoredMergeStates>;

// From tf's copy, which gh's poll keeps (#3400). Before its first poll none counts as conflicting or blocked; the copy
// filling runs every machine again.
const mergeStatesOnce = (cwd: string, open: OpenPullRequest[]): MergeStates =>
  once(
    async () =>
      (await storedMergeStates(cwd, new Map(open.map(({ number, headSha }) => [number, headSha])))) ?? {
        conflicting: new Set<number>(),
        blocked: new Set<number>(),
      },
  );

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
  conflicted: Conflicted,
  blocked: Stuck,
): Promise<PullRequestInput> => {
  const { cwd } = tick;
  // A draft counts as auto-merge off, so SET_TO_AUTOMERGE marks it ready (#1233).
  const autoMerge = pr.autoMerge && !pr.draft;
  const issueAgentWorking = await otherAgentRunning(cwd, pr.head, ISSUE_STATE_FILE);
  const view = await (tick.trainView ?? trainViewOf(tick))();
  const feeder = view.train && isFeeder(pr);
  const none = { autoMerge, conflicted: false, newComments: false, culprit: false, stuck: false, issueAgentWorking, feeder };
  if (view.train && isTrain(pr)) {
    return { ...none, agentWorking: false, train: true };
  }
  if (await pullRequestAgentWorking(cwd, pr.head)) {
    return { ...none, agentWorking: true };
  }
  if (await conflicted()) {
    return { ...none, agentWorking: false, conflicted: true };
  }
  if (await newComments(tick, pr)) {
    return { ...none, agentWorking: false, newComments: true };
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
const agentOf = (tick: PullRequestTick, pr: OpenPullRequest, { conflicted: conflicting, culprit }: PullRequestInput): Action => {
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
    const launch = requestAgent(requests, { kind: 'pr', number: pr.number });
    const target = pullRequestAgent({ github, repo, cwd, pr, launch });
    const state = await agentStep(target, { lastChange: latest(changes) });
    // tf's own comment counts as acting before its event arrives, so the next tick reads the comments again.
    if (state === 'COMMENT') {
      known?.delete(pr.number);
    }
  };
};

export const tickPullRequest = async (given: PullRequestTick, pr: OpenPullRequest, isConflicted: Conflicted, isStuck: Stuck) => {
  const tick = { ...given, trainView: given.trainView ?? once(trainViewOf(given)) };
  const { github, repo } = tick;
  const input = await pullRequestInput(tick, pr, isConflicted, isStuck);
  const state = pullRequestState(input);
  decided('pull-request', pr.number, state, input);
  await pullRequestImplementor({ github, repo, pr, agent: agentOf(tick, pr, input) })[state]();
  await watchEnd(tick.cwd, tick.onAgentEnd, pr);
  if (tick.onAgentEnd) {
    tick.onEndWatched?.(pr.number);
  }
  return state;
};

// An event says only that the pull request changed. It is taken from the open list, which the hub polls anyway, rather
// than read alone: that read's ETag never holds (#1139). A closed one only has its agent stopped.
export const tickPullRequestNumber = async (tick: PullRequestTick, number: number) => {
  const open = await openPullRequests(tick.github, tick.repo);
  const pr = open.find(({ number: each }) => each === number);
  if (!pr) {
    await stopClosedAgents(
      tick,
      open.map(({ head }) => head),
      (_number, error) => {
        throw error;
      },
    );
    return;
  }
  const states = mergeStatesOnce(tick.cwd, open);
  return tickPullRequest(tick, pr, conflictingIn(states, number), stuckIn(tick.github, tick.repo, states, number));
};

// Which open pull requests conflict and which GitHub blocks come from tf's copy, read only once a machine looks at them.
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
  const states = mergeStatesOnce(tick.cwd, open);
  const details = once(async () => gh.pullRequestDetails(tick.github, tick.repo, [...(await states()).blocked]));
  const stuckOne = (number: number) => async () =>
    (await states()).blocked.has(number) && (await details()).some(detail => detail.number === number && gh.isStuck(detail));
  const ticked: [number, PullRequestState][] = [];
  const openIds = new Set(open.map(({ number }) => String(number)));
  forgetAll('pull-request', id => openIds.has(id));
  forgetAll('agent', id => !id.startsWith('pr #') || openIds.has(id.slice('pr #'.length)));
  await stopClosedAgents(
    tick,
    open.map(({ head }) => head),
    onError,
  );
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
