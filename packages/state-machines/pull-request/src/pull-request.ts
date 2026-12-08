import { machine } from "twilight-state-machine";

// AGENT enters the agent machine with the pull request's parameters (agent.md).
export type PullRequestState = "DISABLE_AUTOMERGE" | "SET_TO_AUTOMERGE" | "AGENT" | "STUCK" | "WAIT";

export interface PullRequestInput {
  // From its start until it has delivered or commented; auto-merge stays off meanwhile, so the PR can't merge under it (#913).
  agentWorking: boolean;
  autoMerge: boolean;
  conflicted: boolean;
  // Since tf's latest push or comment on the PR.
  newComments: boolean;
  // Labeled run-ci, and its newest own tests.yml run on its head failed after tf's latest push or comment on the PR.
  ownTestsFailed: boolean;
  // Bisection narrowed a train's failed run to it, it has no commit since, and tf has not acted on it since (#1733).
  trainCulprit: boolean;
  // Not a draft, auto-merge on, required checks passing, yet GitHub has reported it BLOCKED for minutes (#1274).
  stuck: boolean;
  // Its issue's agent works in the same worktree; one agent at a time there (#1489).
  issueAgentWorking: boolean;
}

export type PullRequestInputs = { [K in keyof PullRequestInput]: AsyncIterable<PullRequestInput[K]> };

export const pullRequestState = (input: PullRequestInput): PullRequestState => {
  // Its agent working first keeps the worktree; the issue's agent waits for it.
  if (input.issueAgentWorking && !input.agentWorking) { return input.autoMerge ? "DISABLE_AUTOMERGE" : "WAIT"; }
  const needsAgent = input.agentWorking || input.conflicted || input.newComments || input.ownTestsFailed || input.trainCulprit;
  // Auto-merge goes off before the agent starts, or the PR can merge under it (#1198).
  if (needsAgent) { return input.autoMerge ? "DISABLE_AUTOMERGE" : "AGENT"; }
  if (!input.autoMerge) { return "SET_TO_AUTOMERGE"; }
  return input.stuck ? "STUCK" : "WAIT";
};

export const pullRequestMachine = (inputs: PullRequestInputs): AsyncGenerator<PullRequestState, void, undefined> =>
  machine(inputs, pullRequestState);
