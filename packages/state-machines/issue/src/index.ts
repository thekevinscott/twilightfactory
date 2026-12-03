import { machine } from "twilight-state-machine";

// AGENT: the issue enters the agent machine with the issue's parameters.
export type IssueState = "WAIT" | "STOP_AGENT" | "CLEANUP" | "CLOSE" | "AGENT";

export interface IssueInput {
  issue: "open" | "closed";
  labels: readonly string[];
  subIssues: { total: number; open: number };
  worktree: boolean;
  // `state` from `.state/agent/agent.json` in the worktree, if it exists.
  agentState: string | undefined;
}

export type IssueInputs = { [K in keyof IssueInput]: AsyncIterable<IssueInput[K]> };

export const issueState = ({ issue, labels, subIssues, worktree, agentState }: IssueInput): IssueState => {
  if (issue === "closed") {
    if (!worktree) { return "WAIT"; }
    return agentState === "working" ? "STOP_AGENT" : "CLEANUP";
  }
  if (subIssues.total > 0) { return subIssues.open > 0 ? "WAIT" : "CLOSE"; }
  return labels.includes("claim") ? "AGENT" : "WAIT";
};

export const issueMachine = (inputs: IssueInputs): AsyncGenerator<IssueState, void, undefined> => machine(inputs, issueState);
