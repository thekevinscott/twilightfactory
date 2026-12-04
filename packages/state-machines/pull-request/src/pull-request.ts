import { machine } from "twilight-state-machine";

// AGENT enters the agent machine with the pull request's parameters (agent.md).
export type PullRequestState = "SET_TO_AUTOMERGE" | "AGENT" | "WAIT";

export interface PullRequestInput {
  autoMerge: boolean;
  conflicted: boolean;
  // Since tf's latest push or comment on the PR.
  newComments: boolean;
  // Labeled run-ci, and its newest own tests.yml run on its head failed.
  ownTestsFailed: boolean;
}

export type PullRequestInputs = { [K in keyof PullRequestInput]: AsyncIterable<PullRequestInput[K]> };

export const pullRequestState = (input: PullRequestInput): PullRequestState => {
  if (!input.autoMerge) { return "SET_TO_AUTOMERGE"; }
  if (input.conflicted || input.newComments || input.ownTestsFailed) { return "AGENT"; }
  return "WAIT";
};

export const pullRequestMachine = (inputs: PullRequestInputs): AsyncGenerator<PullRequestState, void, undefined> =>
  machine(inputs, pullRequestState);
