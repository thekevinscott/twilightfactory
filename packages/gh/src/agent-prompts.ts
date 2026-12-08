// What an agent's task carries: tf's agents have no GitHub access (#805). The loop builds it for `tf prompt` from
// what its client holds, so these send only what it doesn't hold yet (#1403).
import type { Octokit } from "@octokit/rest";
import { issuePullRequests } from "./fix-pull-requests.js";
import { commitDate, headRun, isRed, RUN_CI_LABEL, type Run, WORKFLOW } from "./index.js";
import { culpritMark, workflowRun } from "./train-culprit.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export interface ThreadComment {
  body: string;
  createdAt: string;
}

const threadComments = async (github: Octokit, repo: string, number: number, { bots = true } = {}): Promise<ThreadComment[]> =>
  (await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 })).data
    .filter(({ user }) => bots || user?.type !== "Bot")
    .map(({ body, created_at }) => ({ body: body ?? "", createdAt: created_at }));

// The comments people left on an issue or pull request, without bots'.
export const humanComments = (github: Octokit, repo: string, number: number) => threadComments(github, repo, number, { bots: false });

export interface IssueThread {
  title: string;
  body: string;
  comments: ThreadComment[];
  // Its pull requests closed without merging, each with its comments (#1115).
  rejected: { url: string; comments: ThreadComment[] }[];
}

export const issueThread = async (github: Octokit, repo: string, issue: number): Promise<IssueThread> => {
  const [{ data }, comments] = await Promise.all([
    github.rest.issues.get({ ...split(repo), issue_number: issue }),
    threadComments(github, repo, issue),
  ]);
  const closed = await issuePullRequests(github, repo, issue, { closed: true }).then(pulls => pulls.filter(pr => pr.closed && !pr.merged), () => []);
  const rejected = await Promise.all(closed.map(async pr => ({ url: pr.url, comments: await threadComments(github, repo, pr.number) })));
  return { title: data.title, body: data.body ?? "", comments, rejected };
};

export interface PullRequestThread {
  number: number;
  url: string;
  head: string;
  base: string;
  comments: ThreadComment[];
  // A run-ci pull request is judged by its own tests run (#893): its run at the head, when that failed or timed out. A
  // train's culprit gets the train run bisection blamed it for, until its head moves past the mark (#1733).
  failedRun?: Run;
}

const culpritRun = async (github: Octokit, repo: string, sha: string, comments: ThreadComment[]): Promise<Run | undefined> => {
  const mark = culpritMark(comments);
  if (mark === undefined) { return undefined; }
  const pushedAt = await commitDate(github, repo, sha);
  if (pushedAt !== undefined && Date.parse(pushedAt) >= Date.parse(mark.createdAt)) { return undefined; }
  return workflowRun(github, repo, mark.runId);
};

export const pullRequestThread = async (github: Octokit, repo: string, number: number): Promise<PullRequestThread> => {
  const [{ data }, comments] = await Promise.all([github.rest.pulls.get({ ...split(repo), pull_number: number }), humanComments(github, repo, number)]);
  const runCi = (data.labels ?? []).some(({ name }) => name === RUN_CI_LABEL);
  const run = runCi ? await headRun(github, repo, data.head.sha, WORKFLOW) : null;
  const failedRun = run && isRed(run) ? run : await culpritRun(github, repo, data.head.sha, comments);
  return {
    number,
    url: data.html_url,
    head: data.head.ref,
    base: data.base.ref,
    comments,
    ...(failedRun ? { failedRun } : {}),
  };
};
