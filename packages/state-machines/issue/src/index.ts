import { machine } from 'twilight-state-machine';

// AGENT: the issue enters the agent machine with the issue's parameters.
export type IssueState = 'WAIT' | 'STOP_AGENT' | 'CLEANUP' | 'CLOSE' | 'AGENT';

export interface IssueInput {
  issue: 'open' | 'closed';
  labels: readonly string[];
  subIssues: { total: number; open: number };
  worktree: boolean;
  // `state` from `.state/agent/agent.json` in the worktree, if it exists.
  agentState: string | undefined;
  // The `auto-pickup` setting: every workable open issue counts as claimed.
  autoPickup: boolean;
  // GitHub has the issue blocked by an open issue.
  blocked: boolean;
  // Its pull request's agent works in the same worktree; one agent at a time there (#1489).
  pullRequestAgentWorking: boolean;
}

export type IssueInputs = { [K in keyof IssueInput]: AsyncIterable<IssueInput[K]> };

const agentWorking = ({ worktree, agentState }: IssueInput) => worktree && agentState === 'working';

export const issueState = (input: IssueInput): IssueState => {
  const { issue, labels, subIssues, worktree, autoPickup, blocked, pullRequestAgentWorking } = input;
  if (issue === 'closed') {
    if (!worktree) {
      return 'WAIT';
    }
    return agentWorking(input) ? 'STOP_AGENT' : 'CLEANUP';
  }
  if (subIssues.total > 0) {
    return subIssues.open > 0 ? 'WAIT' : 'CLOSE';
  }
  // A running agent stops too, keeping its worktree; it starts again once nothing blocks the issue (#1829).
  if (blocked || labels.includes('icebox')) {
    return agentWorking(input) ? 'STOP_AGENT' : 'WAIT';
  }
  if (pullRequestAgentWorking) {
    return 'WAIT';
  }
  return autoPickup || labels.includes('claim') ? 'AGENT' : 'WAIT';
};

export const issueMachine = (inputs: IssueInputs): AsyncGenerator<IssueState, void, undefined> => machine(inputs, issueState);
