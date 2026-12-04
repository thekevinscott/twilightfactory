import { machine } from "twilight-state-machine";

// AGENT enters the agent machine with the pull request's parameters (agent.md).
export type PullRequestState = "SET_TO_AUTOMERGE" | "AGENT" | "FOLLOW_UP" | "WAIT";

export interface PullRequestInput {
  merged: boolean;
  // Its worktree's branch has commits no remote has, with changes main lacks.
  unpushed: boolean;
  // An agent's state file in its worktree says working, with a live pid.
  agentWorking: boolean;
  autoMerge: boolean;
  conflicted: boolean;
  // Since tf's latest push or comment on the PR.
  newComments: boolean;
}

export type PullRequestInputs = { [K in keyof PullRequestInput]: AsyncIterable<PullRequestInput[K]> };

export const pullRequestState = (input: PullRequestInput): PullRequestState => {
  if (input.merged) { return input.unpushed && !input.agentWorking ? "FOLLOW_UP" : "WAIT"; }
  if (!input.autoMerge) { return "SET_TO_AUTOMERGE"; }
  if (input.conflicted || input.newComments) { return "AGENT"; }
  return "WAIT";
};

export const pullRequestMachine = (inputs: PullRequestInputs): AsyncGenerator<PullRequestState, void, undefined> =>
  machine(inputs, pullRequestState);
