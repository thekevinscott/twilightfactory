import * as gh from "twilight-gh";
import { type PullRequestInput, pullRequestState } from "twilight-pull-request-machine";
import { type AgentRequests, requestAgent } from "./agent-requests.js";
import { type Action, type GitHub, nothing } from "./implementors/action.js";
import { agentStep, targetLastChange } from "./implementors/agent.js";
import { type PullRequestRef, pullRequestAgent, pullRequestImplementor } from "./implementors/pull-request.js";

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
}

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export const openPullRequests = async (github: GitHub, repo: string): Promise<OpenPullRequest[]> => {
  const { data } = await github.rest.pulls.list({ ...split(repo), state: "open", per_page: 100 });
  return data.map(item => ({
    number: item.number,
    nodeId: item.node_id,
    draft: item.draft ?? false,
    head: item.head.ref,
    base: item.base.ref,
    headSha: item.head.sha,
    url: item.html_url,
    autoMerge: item.auto_merge !== null,
    labels: item.labels.map(({ name }) => name),
  }));
};

// A bot that comments after each push would otherwise restart the agent after every delivery (#799).
export const comments = async (github: GitHub, repo: string, number: number): Promise<Comment[]> =>
  (await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 })).data.filter(({ user }) => user?.type !== "Bot").map(({ body, created_at }) => ({
    body: body ?? "",
    createdAt: created_at,
  }));

const conflicted = async (github: GitHub, repo: string, number: number) =>
  (await github.rest.pulls.get({ ...split(repo), pull_number: number })).data.mergeable_state === "dirty";

const latest = (times: string[]) => times.toSorted((a, b) => Date.parse(a) - Date.parse(b)).at(-1);

// tf last acted at its latest comment or push; the head commit's date stands for the push.
const newComments = async (github: GitHub, repo: string, pr: OpenPullRequest) => {
  const all = await comments(github, repo, pr.number);
  const others = targetLastChange(all);
  const tf = latest(all.filter(comment => targetLastChange([comment]) === undefined).map(({ createdAt }) => createdAt));
  if (others === undefined || (tf !== undefined && Date.parse(tf) >= Date.parse(others))) { return false; }
  const { data } = await github.rest.repos.getCommit({ ...split(repo), ref: pr.headSha });
  const pushed = data.commit.committer?.date;
  return pushed === undefined || Date.parse(others) > Date.parse(pushed);
};

const tfLastActed = async (github: GitHub, repo: string, pr: OpenPullRequest) => {
  const all = await comments(github, repo, pr.number);
  const tf = all.filter(comment => targetLastChange([comment]) === undefined).map(({ createdAt }) => createdAt);
  const { data } = await github.rest.repos.getCommit({ ...split(repo), ref: pr.headSha });
  const pushed = data.commit.committer?.date;
  return latest(pushed === undefined ? tf : [...tf, pushed]);
};

// Same rule as main: only a failure or a job timeout counts, and a run still going does not. A run that finished
// before tf last acted was already the agent's turn, or an agent that can't fix it would restart every tick.
const ownTestsFailed = async (github: GitHub, repo: string, pr: OpenPullRequest) => {
  if (!pr.labels.includes(gh.RUN_CI_LABEL)) { return false; }
  const { data } = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: gh.WORKFLOW, head_sha: pr.headSha, per_page: 1 });
  const [run] = data.workflow_runs;
  if (run?.status !== "completed" || (run.conclusion !== "failure" && run.conclusion !== "timed_out")) { return false; }
  const acted = await tfLastActed(github, repo, pr);
  return acted === undefined || Date.parse(run.updated_at) > Date.parse(acted);
};

// Read in the machine's order and only as far as it looks, which spares GitHub's rate limit.
// agentWorking is false until its fetch lands (#913).
export const pullRequestInput = async (github: GitHub, repo: string, pr: OpenPullRequest): Promise<PullRequestInput> => {
  if (!pr.autoMerge) { return { agentWorking: false, autoMerge: false, conflicted: false, newComments: false, ownTestsFailed: false }; }
  if (await conflicted(github, repo, pr.number)) { return { agentWorking: false, autoMerge: true, conflicted: true, newComments: false, ownTestsFailed: false }; }
  if (await newComments(github, repo, pr)) { return { agentWorking: false, autoMerge: true, conflicted: false, newComments: true, ownTestsFailed: false }; }
  return { agentWorking: false, autoMerge: true, conflicted: false, newComments: false, ownTestsFailed: await ownTestsFailed(github, repo, pr) };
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

export const tickPullRequest = async (tick: PullRequestTick, pr: OpenPullRequest) => {
  const { github, repo } = tick;
  const input = await pullRequestInput(github, repo, pr);
  const state = pullRequestState(input);
  await pullRequestImplementor({ github, repo, pr, agent: agentOf(tick, pr, input.conflicted) })[state]();
  return state;
};

// Drafts wait on Kevin, and GitHub refuses them auto-merge, so they are not ticked.
export const tickPullRequests = async (tick: PullRequestTick, onError: (number: number, error: unknown) => void) => {
  const open = await openPullRequests(tick.github, tick.repo);
  for (const pr of open) {
    if (pr.draft) { continue; }
    await tickPullRequest(tick, pr).catch((error: unknown) => {
      if (gh.isRateLimit(error)) { throw error; }
      onError(pr.number, error);
    });
  }
};
