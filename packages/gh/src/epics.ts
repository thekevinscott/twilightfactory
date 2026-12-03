import type { Octokit } from "@octokit/rest";
import { machine } from "twilight-machine";
import type { IssueStatus } from "./issues.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export type EpicState = "OPEN" | "DONE";

export interface Epic {
  number: number;
  state: EpicState;
}

// Done once it has sub-issues and every one is closed, merged or not planned alike (#442).
// Fewer sub-issues read than its total means a second page, so it stays open.
const epicState = ({ progress, subIssues = [] }: IssueStatus): EpicState =>
  progress !== undefined && progress.total > 0 && subIssues.length === progress.total && subIssues.every(sub => sub.state === "closed")
    ? "DONE"
    : "OPEN";

// Any open issue with sub-issues is an epic, as in the pane. Each issue list in is one state out (#668).
export const epicMachine = (issues: AsyncIterable<IssueStatus[]>) =>
  machine({ issues }, ({ issues: list }): Epic[] =>
    list
      .filter(({ state, progress }) => state === "open" && progress !== undefined)
      .map(issue => ({ number: issue.number, state: epicState(issue) })));

export const closeDoneEpics = async (github: Octokit, repo: string, states: Epic[]): Promise<number[]> => {
  const done = states.filter(({ state }) => state === "DONE").map(({ number }) => number);
  for (const number of done) {
    await github.rest.issues.update({ ...split(repo), issue_number: number, state: "closed", state_reason: "completed" });
  }
  return done;
};
