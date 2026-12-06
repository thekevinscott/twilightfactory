// The open pull request on an issue's branch, as the issue view's PR and Diff tabs draw it (#939).
import type { Octokit } from "@octokit/rest";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export interface BranchPullRequest {
  number: number;
  title: string;
  url: string;
  body: string;
  comments: { author: string; createdAt: string; body: string }[];
  // Each file's header and patch, as `git diff` prints them; GitHub leaves out a binary or very large file's patch.
  diff: string[];
  additions: number;
  deletions: number;
}

export const issuePullRequest = async (github: Octokit, repo: string, issue: number): Promise<BranchPullRequest | undefined> => {
  const { data } = await github.rest.pulls.list({ ...split(repo), state: "open", per_page: 100 });
  const pr = data.find(({ head }) => head.ref === `issue-${issue}`);
  if (!pr) { return undefined; }
  const [{ data: comments }, { data: files }] = await Promise.all([
    github.rest.issues.listComments({ ...split(repo), issue_number: pr.number, per_page: 100 }),
    github.rest.pulls.listFiles({ ...split(repo), pull_number: pr.number, per_page: 100 }),
  ]);
  return {
    number: pr.number,
    title: pr.title,
    url: pr.html_url,
    body: pr.body ?? "",
    comments: comments.map(comment => ({ author: comment.user?.login ?? "", createdAt: comment.created_at, body: comment.body ?? "" })),
    diff: files.flatMap(({ filename, patch }) => [`diff --git a/${filename} b/${filename}`].concat((patch ?? "Binary or too large to show").split("\n"))),
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
};
