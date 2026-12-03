import * as gh from "twilight-gh";
import { type PullRequestInput, pullRequestState } from "twilight-pull-request-machine";
import { agentWrapper } from "./agent-wrapper.js";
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

// The command line of a pull request's agent, run in its worktree (pullRequestAgentCommand).
export type PullRequestCommand = (pr: OpenPullRequest, comments: Comment[]) => (dir: string) => string[];

export interface PullRequestTick {
  github: GitHub;
  repo: string;
  cwd: string;
  // Without it, AGENT does nothing.
  command?: PullRequestCommand;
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
const comments = async (github: GitHub, repo: string, number: number): Promise<Comment[]> =>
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

// Read in the machine's order and only as far as it looks, which spares GitHub's rate limit.
export const pullRequestInput = async (github: GitHub, repo: string, pr: OpenPullRequest): Promise<PullRequestInput> => {
  if (!pr.autoMerge) { return { autoMerge: false, conflicted: false, newComments: false }; }
  if (await conflicted(github, repo, pr.number)) { return { autoMerge: true, conflicted: true, newComments: false }; }
  return { autoMerge: true, conflicted: false, newComments: await newComments(github, repo, pr) };
};

// One step of the agent machine with the PR's parameters.
const agentOf = ({ github, repo, cwd, command }: PullRequestTick, pr: OpenPullRequest): Action => {
  if (!command) { return nothing; }
  return async () => {
    const all = await comments(github, repo, pr.number);
    const target = pullRequestAgent({ github, repo, cwd, pr, launch: agentWrapper(command(pr, all)) });
    await agentStep(target, { labels: pr.labels, lastChange: targetLastChange(all) });
  };
};

export const tickPullRequest = async (tick: PullRequestTick, pr: OpenPullRequest) => {
  const { github, repo } = tick;
  const state = pullRequestState(await pullRequestInput(github, repo, pr));
  await pullRequestImplementor({ github, repo, pr, agent: agentOf(tick, pr) })[state]();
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
