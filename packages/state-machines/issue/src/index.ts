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
  // The `auto-pickup` setting: every open issue but an `icebox` one counts as claimed.
  autoPickup: boolean;
  // Its epic is labeled `claim`: its open sub-issues start, each once the siblings it waits on have closed.
  epicClaimed: boolean;
  // Open siblings it depends on: GitHub's blocked-by relation, or its body naming them.
  waitsOn: number;
}

export type IssueInputs = { [K in keyof IssueInput]: AsyncIterable<IssueInput[K]> };

export const issueState = ({ issue, labels, subIssues, worktree, agentState, autoPickup, epicClaimed, waitsOn }: IssueInput): IssueState => {
  if (issue === "closed") {
    if (!worktree) { return "WAIT"; }
    return agentState === "working" ? "STOP_AGENT" : "CLEANUP";
  }
  if (subIssues.total > 0) { return subIssues.open > 0 ? "WAIT" : "CLOSE"; }
  if (labels.includes("claim")) { return "AGENT"; }
  if (epicClaimed) { return waitsOn > 0 ? "WAIT" : "AGENT"; }
  return autoPickup && !labels.includes("icebox") ? "AGENT" : "WAIT";
};

export const issueMachine = (inputs: IssueInputs): AsyncGenerator<IssueState, void, undefined> => machine(inputs, issueState);
