import type * as gh from 'twilight-gh';
import { type PullRequestInput, pullRequestState } from 'twilight-pull-request-machine';
import type { AgentRequests } from './agent-requests.js';
import { type GitHub, nothing } from './implementors/action.js';
import { otherAgentRunning } from './implementors/agent.js';
import { PULL_REQUEST_STATE_FILE, pullRequestImplementor } from './implementors/pull-request.js';

// Each closed pull request's number by head branch, from gh's `pull_request.closed`, until tf has looked for its agent.
// A close made while tf was down is missed (#1850).
export const closedByBranch = new Map<string, number>();

export const addClosed = (closed: Map<string, number>, { head, number }: Pick<gh.ClosedPullRequest, 'head' | 'number'>) => {
  closed.set(head, number);
};

const closedInput: PullRequestInput = {
  agentWorking: true,
  autoMerge: false,
  conflicted: false,
  newComments: false,
  ownTestsFailed: false,
  culprit: false,
  stuck: false,
  issueAgentWorking: false,
  closed: true,
};

export interface ClosedTick {
  github: GitHub;
  repo: string;
  cwd: string;
  requests?: AgentRequests;
  closed?: Map<string, number>;
}

// A merged or closed pull request leaves the open list, so its agent is found by the branch gh's event named, with no
// read of GitHub (#1836, #1850). A branch still in the open list waits for it to catch up, or was reopened.
// Without agent requests from the host, tf runs no agents, so it has none to stop.
export const stopClosedAgents = async (tick: ClosedTick, openHeads: string[], onError: (number: number, error: unknown) => void) => {
  const { github, repo, cwd, requests, closed = closedByBranch } = tick;
  if (!requests) {
    return;
  }
  for (const [branch, number] of closed) {
    if (openHeads.includes(branch)) {
      continue;
    }
    closed.delete(branch);
    if (!(await otherAgentRunning(cwd, branch, PULL_REQUEST_STATE_FILE))) {
      continue;
    }
    const pr = { number, nodeId: '', draft: false, head: branch };
    await pullRequestImplementor({ github, repo, pr, agent: nothing, stopAgent: requests.stop, cwd })
      [pullRequestState(closedInput)]()
      .catch((error: unknown) => {
        onError(number, error);
      });
  }
};
