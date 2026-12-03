import { machine } from "./machine.js";

export type IssueState = "MERGED" | "CLOSED" | "NEEDS_KEVIN" | "WORKING" | "CONFLICTED" | "PR" | "UNCLAIMED";

export interface IssueInput {
  issue: "open" | "completed" | "not_planned";
  fixerPhase: string | undefined;
  agentsAsking: boolean;
  awaitingApproval: boolean;
  agent: boolean;
  conflicted: boolean;
  pullRequest: boolean;
}

export type IssueInputs = { [K in keyof IssueInput]: AsyncIterable<IssueInput[K]> };

// First match wins. An agent at work wins over a conflict it is there to fix, and a conflict over a plain open PR.
export const issueState = (input: IssueInput): IssueState => {
  if (input.issue === "completed") { return "MERGED"; }
  if (input.issue === "not_planned") { return "CLOSED"; }
  if (input.fixerPhase === "question" || input.agentsAsking || input.awaitingApproval) { return "NEEDS_KEVIN"; }
  if (input.agent) { return "WORKING"; }
  if (input.conflicted) { return "CONFLICTED"; }
  if (input.pullRequest) { return "PR"; }
  return "UNCLAIMED";
};

export const issueMachine = (inputs: IssueInputs): AsyncGenerator<IssueState, void, undefined> => machine(inputs, issueState);
