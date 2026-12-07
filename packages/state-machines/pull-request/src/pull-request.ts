import { machine } from "twilight-state-machine";

// AGENT enters the agent machine with the pull request's parameters (agent.md).
export type PullRequestState = "DISABLE_AUTOMERGE" | "SET_TO_AUTOMERGE" | "AGENT" | "WAIT";

export interface PullRequestInput {
  draft: boolean;
  // Kevin's latest review on it is an approval.
  approved: boolean;
  // From its start until it has delivered or commented; auto-merge stays off meanwhile, so the PR can't merge under it (#913).
  agentWorking: boolean;
  autoMerge: boolean;
  conflicted: boolean;
  // Since tf's latest push or comment on the PR.
  newComments: boolean;
  // Labeled run-ci, and its newest own tests.yml run on its head failed after tf's latest push or comment on the PR.
  ownTestsFailed: boolean;
}

export type PullRequestInputs = { [K in keyof PullRequestInput]: AsyncIterable<PullRequestInput[K]> };

export const pullRequestState = (input: PullRequestInput): PullRequestState => {
  if (input.draft && input.approved) { return "SET_TO_AUTOMERGE"; }
  // A draft has auto-merge off, so its agent needs no DISABLE_AUTOMERGE first.
  if (input.draft) {
    return input.agentWorking || input.conflicted || input.newComments || input.ownTestsFailed ? "AGENT" : "WAIT";
  }
  if (input.agentWorking) { return input.autoMerge ? "DISABLE_AUTOMERGE" : "AGENT"; }
  if (!input.autoMerge) { return "SET_TO_AUTOMERGE"; }
  if (input.conflicted || input.newComments || input.ownTestsFailed) { return "AGENT"; }
  return "WAIT";
};

export const pullRequestMachine = (inputs: PullRequestInputs): AsyncGenerator<PullRequestState, void, undefined> =>
  machine(inputs, pullRequestState);
