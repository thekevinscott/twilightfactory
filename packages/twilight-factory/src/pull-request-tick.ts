import { readFile } from "node:fs/promises";
import path from "node:path";
import { type AgentInput, type AgentStateFile, agentState } from "twilight-agent-machine";
import * as gh from "twilight-gh";
import { type PullRequestInput, pullRequestState } from "twilight-pull-request-machine";
import { agentWorktree } from "./agent-worktree.js";
import { type Action, type GitHub, git, nothing } from "./implementors/action.js";
import { type AgentTarget, agentImplementor } from "./implementors/agent.js";
import { PULL_REQUEST_STATE_FILE, type PullRequestRef, pullRequestAgent, pullRequestImplementor } from "./implementors/pull-request.js";

export interface OpenPullRequest extends PullRequestRef {
  url: string;
  headSha: string;
  autoMerge: boolean;
  labels: string[];
}

// A host that starts pull request agents gives each one's launch (#783). Without it, AGENT does nothing.
export type PullRequestLaunch = (pr: OpenPullRequest) => AgentTarget["launch"];

export interface PullRequestTick {
  github: GitHub;
  repo: string;
  cwd: string;
  launch?: PullRequestLaunch;
}

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

// Every comment tf writes carries a `<!-- tf:... -->` marker.
const TF_MARKER = "<!-- tf:";

export const openPullRequests = async (github: GitHub, repo: string): Promise<OpenPullRequest[]> => {
  const { data } = await github.rest.pulls.list({ ...split(repo), state: "open", per_page: 100 });
  return data.map(item => ({
    number: item.number,
    nodeId: item.node_id,
    draft: item.draft ?? false,
    head: item.head.ref,
    headSha: item.head.sha,
    url: item.html_url,
    autoMerge: item.auto_merge !== null,
    labels: item.labels.map(({ name }) => name),
  }));
};

const latest = (times: string[]) => times.toSorted((a, b) => Date.parse(a) - Date.parse(b)).at(-1);

const comments = async (github: GitHub, repo: string, number: number) => {
  const { data } = await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 });
  const tf = (body: string | undefined) => (body ?? "").includes(TF_MARKER);
  return {
    tf: latest(data.filter(({ body }) => tf(body)).map(({ created_at }) => created_at)),
    others: latest(data.filter(({ body }) => !tf(body)).map(({ created_at }) => created_at)),
  };
};

const conflicted = async (github: GitHub, repo: string, number: number) =>
  (await github.rest.pulls.get({ ...split(repo), pull_number: number })).data.mergeable_state === "dirty";

// tf last acted at its latest comment or push; the head commit's date stands for the push.
const newComments = async (github: GitHub, repo: string, pr: OpenPullRequest) => {
  const { tf, others } = await comments(github, repo, pr.number);
  if (others === undefined || (tf !== undefined && Date.parse(tf) >= Date.parse(others))) { return false; }
  const { data } = await github.rest.repos.getCommit({ ...split(repo), ref: pr.headSha });
  const pushed = data.commit.committer?.date;
  return pushed === undefined || Date.parse(others) > Date.parse(pushed);
};

// Read in the machine's order and only as far as it looks, which spares GitHub's rate limit.
export const pullRequestInput = async (github: GitHub, repo: string, pr: OpenPullRequest): Promise<PullRequestInput> => {
  if (!pr.autoMerge) { return { autoMerge: false, conflicted: false, newComments: false }; }
  if (await conflicted(github, repo, pr.number)) { return { autoMerge: true, conflicted: true, newComments: false }; }
  return { autoMerge: true, conflicted: false, newComments: await newComments(github, repo, pr) };
};

const readStateFile = (file: string) =>
  readFile(file, "utf8").then(text => JSON.parse(text) as AgentStateFile, () => undefined);

const pidAlive = (pid: number | undefined) => {
  if (pid === undefined) { return false; }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The PR's agent has commits while its worktree is ahead of the PR's branch, and has delivered once it is not.
export const pullRequestAgentInput = async (github: GitHub, repo: string, cwd: string, pr: OpenPullRequest): Promise<AgentInput> => {
  const dir = await agentWorktree(cwd, pr.head);
  const stateFile = await readStateFile(path.join(dir, PULL_REQUEST_STATE_FILE));
  const ahead = stateFile === undefined ? 0 : Number(await git(dir, "rev-list", "--count", `origin/${pr.head}..HEAD`).catch(() => "0"));
  return {
    stateFile,
    alive: pidAlive(stateFile?.pid),
    labels: pr.labels,
    lastChange: (await comments(github, repo, pr.number)).others,
    hasCommits: ahead > 0,
    delivered: ahead === 0,
  };
};

// One step of the agent machine with the PR's parameters.
const agentStep = ({ github, repo, cwd, launch }: PullRequestTick, pr: OpenPullRequest): Action => {
  if (!launch) { return nothing; }
  return async () => {
    const actions = agentImplementor(pullRequestAgent({ github, repo, cwd, pr, launch: launch(pr) }));
    await actions[agentState(await pullRequestAgentInput(github, repo, cwd, pr))]();
  };
};

export const tickPullRequest = async (tick: PullRequestTick, pr: OpenPullRequest) => {
  const { github, repo } = tick;
  const state = pullRequestState(await pullRequestInput(github, repo, pr));
  await pullRequestImplementor({ github, repo, pr, agent: agentStep(tick, pr) })[state]();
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
