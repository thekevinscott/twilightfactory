import type { Octokit } from "@octokit/rest";
import type { IssueStatus } from "./pane-issues.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

// An epic is done once it has sub-issues and every one is closed, merged or not planned alike (#442).
// Derived from the pane's own read each refresh, so it costs a request only when an epic closes.
export const doneEpics = (issues: IssueStatus[]): number[] =>
  issues
    .filter(({ state, progress, subIssues = [] }) =>
      state === "open" && progress !== undefined && progress.total > 0
      && subIssues.length === progress.total && subIssues.every(sub => sub.state === "closed"))
    .map(issue => issue.number);

export const closeDoneEpics = async (github: Octokit, repo: string, issues: IssueStatus[]): Promise<number[]> => {
  const done = doneEpics(issues);
  for (const number of done) {
    await github.rest.issues.update({ ...split(repo), issue_number: number, state: "closed", state_reason: "completed" });
  }
  return done;
};
