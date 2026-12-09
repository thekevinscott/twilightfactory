import { machine } from 'twilight-state-machine';

// AGENT enters the agent machine with the pull request's parameters (agent.md).
export type PullRequestState = 'DISABLE_AUTOMERGE' | 'SET_TO_AUTOMERGE' | 'AGENT' | 'STOP_AGENT' | 'STUCK' | 'WAIT';

export interface PullRequestInput {
  // From its start until it has delivered or commented; auto-merge stays off meanwhile, so the PR can't merge under it (#913).
  agentWorking: boolean;
  autoMerge: boolean;
  conflicted: boolean;
  // Since tf's latest push or comment on the PR.
  newComments: boolean;
  // A fix train with it as its one failing pull request named it the culprit after tf's latest push or comment on it (#1805).
  culprit: boolean;
  // Not a draft, auto-merge on, required checks passing, yet GitHub has reported it BLOCKED for minutes (#1274).
  stuck: boolean;
  // Its issue's agent works in the same worktree; one agent at a time there (#1489).
  issueAgentWorking: boolean;
  // With merge = "train", a pull request a train lands; tf never sets it to auto-merge (#1802).
  feeder?: boolean;
  // The train's own pull request, or a fix train's. The train machine rebuilds them, so no agent pushes there (#2005).
  train?: boolean;
  // Merged or closed. Its agent would otherwise keep working on a pull request nobody reads (#1836).
  closed?: boolean;
}

export type PullRequestInputs = { [K in keyof PullRequestInput]: AsyncIterable<PullRequestInput[K]> };

export const pullRequestState = (input: PullRequestInput): PullRequestState => {
  if (input.closed) {
    return input.agentWorking ? 'STOP_AGENT' : 'WAIT';
  }
  if (input.train) {
    return 'WAIT';
  }
  // Its agent working first keeps the worktree; the issue's agent waits for it.
  if (input.issueAgentWorking && !input.agentWorking) {
    return input.autoMerge ? 'DISABLE_AUTOMERGE' : 'WAIT';
  }
  const needsAgent = input.agentWorking || input.conflicted || input.newComments || input.culprit;
  // Auto-merge goes off before the agent starts, or the PR can merge under it (#1198).
  if (needsAgent) {
    return input.autoMerge ? 'DISABLE_AUTOMERGE' : 'AGENT';
  }
  if (input.feeder) {
    return 'WAIT';
  }
  if (!input.autoMerge) {
    return 'SET_TO_AUTOMERGE';
  }
  return input.stuck ? 'STUCK' : 'WAIT';
};

export const pullRequestMachine = (inputs: PullRequestInputs): AsyncGenerator<PullRequestState, void, undefined> => machine(inputs, pullRequestState);
