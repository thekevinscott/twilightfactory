import * as gh from "twilight-gh";
import { type PullRequestInput, type PullRequestState, pullRequestState } from "twilight-pull-request-machine";
import { type AgentRequests, requestAgent } from "./agent-requests.js";
import { agentTable } from "./agent-table.js";
import { type Action, type GitHub, nothing, pushed } from "./implementors/action.js";
import { agentStep, agentWorking, targetLastChange } from "./implementors/agent.js";
import { PULL_REQUEST_STATE_FILE, type PullRequestRef, pullRequestImplementor, pullRequestAgent } from "./implementors/pull-request.js";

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
}

export interface PullRequestTick {
  github: GitHub;
  repo: string;
  cwd: string;
  // Without them, AGENT does nothing.
  requests?: AgentRequests;
  // Runs the pull request's machine again once its agent's state file says complete, so delivery skips the wait (#1186).
  onAgentEnd?: (number: number) => void;
}

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

const once = <T>(read: () => Promise<T>) => {
  let started: Promise<T> | undefined;
  return () => {
    started ??= read();
    return started;
  };
};

type PullItem = Awaited<ReturnType<GitHub["rest"]["pulls"]["list"]>>["data"][number];

const openPullRequest = (item: PullItem): OpenPullRequest => ({
  number: item.number,
  nodeId: item.node_id,
  draft: item.draft ?? false,
  head: item.head.ref,
  base: item.base.ref,
  headSha: item.head.sha,
  url: item.html_url,
  autoMerge: item.auto_merge !== null,
  labels: item.labels.map(({ name }) => name),
});

export const openPullRequests = async (github: GitHub, repo: string): Promise<OpenPullRequest[]> => {
  const { data } = await github.rest.pulls.list({ ...split(repo), state: "open", per_page: 100 });
  return data.map(openPullRequest);
};

// A bot that comments after each push would otherwise restart the agent after every delivery (#799).
export const comments = async (github: GitHub, repo: string, number: number): Promise<Comment[]> =>
  (await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 })).data.filter(({ user }) => user?.type !== "Bot").map(({ body, created_at }) => ({
    body: body ?? "",
    createdAt: created_at,
  }));

const mergeableState = async (github: GitHub, repo: string, number: number) =>
  (await github.rest.pulls.get({ ...split(repo), pull_number: number })).data.mergeable_state;

const latest = (times: string[]) => times.toSorted((a, b) => Date.parse(a) - Date.parse(b)).at(-1);

const headPushed = async (github: GitHub, repo: string, pr: OpenPullRequest) =>
  (await github.rest.repos.getCommit({ ...split(repo), ref: pr.headSha })).data.commit.committer?.date;

const tfCommented = (all: Comment[]) => latest(all.filter(comment => targetLastChange([comment]) === undefined).map(({ createdAt }) => createdAt));

// tf last acted at its latest comment or push; the head commit's date stands for the push.
const newComments = async (github: GitHub, repo: string, pr: OpenPullRequest) => {
  const all = await comments(github, repo, pr.number);
  const others = targetLastChange(all);
  const tf = tfCommented(all);
  if (others === undefined || (tf !== undefined && Date.parse(tf) >= Date.parse(others))) { return false; }
  const pushedAt = await headPushed(github, repo, pr);
  return pushedAt === undefined || Date.parse(others) > Date.parse(pushedAt);
};

const GATE = "Main is green";

// The gate passes a run that fails only what main fails (#1048); an agent on that run would race its merge (#1200).
const gateHolds = async (github: GitHub, repo: string, pr: OpenPullRequest, runEnded: string) => {
  const { data } = await github.rest.checks.listForRef({ ...split(repo), ref: pr.headSha, check_name: GATE, per_page: 100 });
  const verdict = data.check_runs
    .filter(({ name, completed_at }) => name === GATE && completed_at !== null)
    .toSorted((a, b) => Date.parse(a.completed_at ?? "") - Date.parse(b.completed_at ?? ""))
    .at(-1);
  return verdict?.conclusion === "failure" && Date.parse(verdict.completed_at ?? "") > Date.parse(runEnded);
};

// Same rule as main: only a failure or a job timeout counts, and a run still going does not. It must also have finished
// after tf last acted, the rule newComments uses, or an agent that gave up with a comment restarts on the same run (#974).
export const ownTestsFailed = async (github: GitHub, repo: string, pr: OpenPullRequest) => {
  if (!pr.labels.includes(gh.RUN_CI_LABEL)) { return false; }
  const { data } = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: gh.WORKFLOW, head_sha: pr.headSha, per_page: 1 });
  const [run] = data.workflow_runs;
  if (run?.status !== "completed" || (run.conclusion !== "failure" && run.conclusion !== "timed_out")) { return false; }
  const acted = latest([tfCommented(await comments(github, repo, pr.number)), await headPushed(github, repo, pr)].filter(at => at !== undefined));
  if (acted !== undefined && Date.parse(run.updated_at) <= Date.parse(acted)) { return false; }
  return gateHolds(github, repo, pr, run.updated_at);
};

const prAgentWorking = (cwd: string, pr: OpenPullRequest) =>
  agentWorking({ cwd, branch: pr.head, from: pr.head, stateFile: PULL_REQUEST_STATE_FILE, delivered: dir => pushed(dir, pr.head) }, pr.labels);

type Conflicted = () => Promise<boolean>;
type Stuck = () => Promise<boolean>;

// Only a pull request GitHub blocks costs the details query, which says whether its required checks pass and since when.
const stuck = async (github: GitHub, repo: string, number: number, blocked: boolean) =>
  blocked && (await gh.pullRequestDetails(github, repo, [number])).some(detail => gh.isStuck(detail));

// Read in the machine's order and only as far as it looks, which spares GitHub's rate limit.
export const pullRequestInput = async (
  github: GitHub,
  repo: string,
  cwd: string,
  pr: OpenPullRequest,
  isConflicted?: Conflicted,
  isStuck?: Stuck,
): Promise<PullRequestInput> => {
  const state = once(() => mergeableState(github, repo, pr.number));
  const conflicted = isConflicted ?? (async () => (await state()) === "dirty");
  const blocked = isStuck ?? (async () => stuck(github, repo, pr.number, (await state()) === "blocked"));
  // A draft counts as auto-merge off, so SET_TO_AUTOMERGE marks it ready (#1233).
  const autoMerge = pr.autoMerge && !pr.draft;
  const none = { autoMerge, conflicted: false, newComments: false, ownTestsFailed: false, stuck: false };
  if (await prAgentWorking(cwd, pr)) { return { ...none, agentWorking: true }; }
  if (await conflicted()) { return { ...none, agentWorking: false, conflicted: true }; }
  if (await newComments(github, repo, pr)) { return { ...none, agentWorking: false, newComments: true }; }
  if (await ownTestsFailed(github, repo, pr)) { return { ...none, agentWorking: false, ownTestsFailed: true }; }
  return { ...none, agentWorking: false, stuck: autoMerge && (await blocked()) };
};

const baseLastCommit = async (github: GitHub, repo: string, pr: OpenPullRequest) =>
  (await github.rest.repos.getCommit({ ...split(repo), ref: pr.base })).data.commit.committer?.date;

// One step of the agent machine with the PR's parameters. While the PR conflicts, its base moving counts as a change,
// or a finished agent that changed nothing never runs again (#850).
const agentOf = ({ github, repo, cwd, requests }: PullRequestTick, pr: OpenPullRequest, conflicting: boolean): Action => {
  if (!requests) { return nothing; }
  return async () => {
    const all = await comments(github, repo, pr.number);
    const changes = [targetLastChange(all), conflicting ? await baseLastCommit(github, repo, pr) : undefined].filter(at => at !== undefined);
    const launch = requestAgent(requests, { kind: "pr", number: pr.number });
    const target = pullRequestAgent({ github, repo, cwd, pr, launch });
    await agentStep(target, { labels: pr.labels, lastChange: latest(changes) });
  };
};

// One listener on each checkout's agent table, with each pull request it has ticked by head branch.
const endWatches = new Map<string, { heads: Map<string, number>; stop: Promise<() => void> }>();

// Without the table, the tick still delivers.
const watchEnd = async ({ cwd, onAgentEnd }: PullRequestTick, pr: OpenPullRequest) => {
  if (!onAgentEnd) { return; }
  let watch = endWatches.get(cwd);
  if (!watch) {
    const heads = new Map<string, number>();
    const stop = agentTable(cwd).then(({ onEnd }) =>
      onEnd(({ worktree, kind }) => {
        const number = heads.get(worktree);
        if (kind === "pr" && number !== undefined) { onAgentEnd(number); }
      }));
    const started = { heads, stop };
    watch = started;
    endWatches.set(cwd, started);
    stop.catch(() => {
      if (endWatches.get(cwd) === started) { endWatches.delete(cwd); }
    });
  }
  watch.heads.set(pr.head, pr.number);
  await watch.stop.catch(() => undefined);
};

export const stopAgentEndWatches = () => {
  for (const { stop } of endWatches.values()) { void stop.then(unwatch => unwatch(), () => undefined); }
  endWatches.clear();
};

export const tickPullRequest = async (tick: PullRequestTick, pr: OpenPullRequest, isConflicted?: Conflicted, isStuck?: Stuck) => {
  const { github, repo, cwd } = tick;
  const input = await pullRequestInput(github, repo, cwd, pr, isConflicted, isStuck);
  const state = pullRequestState(input);
  await pullRequestImplementor({ github, repo, pr, agent: agentOf(tick, pr, input.conflicted) })[state]();
  await watchEnd(tick, pr);
  return state;
};

// An event says only that the pull request changed, so it is read fresh. A closed one has no machine to run.
export const tickPullRequestNumber = async (tick: PullRequestTick, number: number) => {
  const { data } = await tick.github.rest.pulls.get({ ...split(tick.repo), pull_number: number });
  if (data.state !== "open") { return; }
  return tickPullRequest(
    tick,
    openPullRequest(data as PullItem),
    async () => data.mergeable_state === "dirty",
    () => stuck(tick.github, tick.repo, number, data.mergeable_state === "blocked"),
  );
};

// Which open pull requests conflict and which GitHub blocks come from one query, asked only once a machine looks at them.
// Only the blocked ones cost the details query.
export const tickPullRequests = async (tick: PullRequestTick, onError: (number: number, error: unknown) => void) => {
  const open = await openPullRequests(tick.github, tick.repo);
  const states = once(() => gh.mergeStates(tick.github, tick.repo));
  const conflicting = (number: number) => async () => (await states()).conflicting.has(number);
  const details = once(async () => gh.pullRequestDetails(tick.github, tick.repo, [...(await states()).blocked]));
  const stuckOne = (number: number) => async () =>
    (await states()).blocked.has(number) && (await details()).some(detail => detail.number === number && gh.isStuck(detail));
  const ticked: [number, PullRequestState][] = [];
  for (const pr of open) {
    await tickPullRequest(tick, pr, conflicting(pr.number), stuckOne(pr.number)).then(
      state => {
        ticked.push([pr.number, state]);
      },
      (error: unknown) => {
        if (gh.isRateLimit(error)) { throw error; }
        onError(pr.number, error);
      },
    );
  }
  return ticked;
};
