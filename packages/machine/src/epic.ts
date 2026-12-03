import { machine } from "./machine.js";

export type EpicState = "OPEN" | "DONE";

export interface Epic {
  number: number;
  state: EpicState;
}

// The fields of an issue that decide its epic state; twilight-gh's IssueStatus fits.
export interface EpicInput {
  number: number;
  state: "open" | "closed";
  progress?: { done: number; total: number };
  subIssues?: EpicInput[];
}

// Done once it has sub-issues and every one is closed, merged or not planned alike (#442).
// Fewer sub-issues read than its total means a second page, so it stays open.
const epicState = ({ progress, subIssues = [] }: EpicInput): EpicState =>
  progress !== undefined && progress.total > 0 && subIssues.length === progress.total && subIssues.every(sub => sub.state === "closed")
    ? "DONE"
    : "OPEN";

// Any open issue with sub-issues is an epic, as in the pane. Each issue list in is one state out (#668).
export const epicMachine = (issues: AsyncIterable<EpicInput[]>) =>
  machine({ issues }, ({ issues: list }): Epic[] =>
    list
      .filter(({ state, progress }) => state === "open" && progress !== undefined)
      .map(issue => ({ number: issue.number, state: epicState(issue) })));
