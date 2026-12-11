import { type PullRequestInput, pullRequestState } from 'twilight-pull-request-machine';
import type { AgentRequests } from './agent-requests.js';
import { type GitHub, nothing } from './implementors/action.js';
import { otherAgentRunning } from './implementors/agent.js';
import { database } from './dirsql.js';
import { PULL_REQUEST_STATE_FILE, pullRequestAgentUndelivered, pullRequestImplementor } from './implementors/pull-request.js';
import type { ClosedPullRequest } from './worktrees.js';

const closedInput: PullRequestInput = {
  agentWorking: true,
  autoMerge: false,
  conflicted: false,
  newComments: false,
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
}

// The newest pull request per branch in tf's store, when it merged or closed. The store, not GitHub, so a tick makes no
// read of its own (#3388).
const closedInStore = async (cwd: string) => {
  const rows = await database(cwd).query('SELECT number, head, state FROM pull_requests WHERE head IS NOT NULL ORDER BY updated_at DESC, number DESC');
  const seen = new Set<string>();
  const closed = new Map<string, ClosedPullRequest>();
  for (const { number, head, state } of rows) {
    if (typeof head !== 'string' || seen.has(head)) {
      continue;
    }
    seen.add(head);
    if (typeof number === 'number' && (state === 'closed' || state === 'merged')) {
      closed.set(head, { number, merged: state === 'merged' });
    }
  }
  return closed;
};

// A merged or closed pull request leaves the open list, so it is found in tf's store of pull requests on every tick, so
// a close made while tf was down counts too (#1836, #1859). An agent that finished after a merge with
// undelivered commits counts as working, so STOP_AGENT delivers them (#1894). A branch still in the open list waits
// for it to catch up, or was reopened. Without agent requests from the host, tf runs no agents, so it has none to stop.
export const stopClosedAgents = async (tick: ClosedTick, openHeads: string[], onError: (number: number, error: unknown) => void) => {
  const { github, repo, cwd, requests } = tick;
  if (!requests) {
    return;
  }
  const closed = await closedInStore(cwd);
  for (const [branch, { number, merged }] of closed) {
    if (openHeads.includes(branch)) {
      continue;
    }
    const working = (await otherAgentRunning(cwd, branch, PULL_REQUEST_STATE_FILE)) || (merged && (await pullRequestAgentUndelivered(cwd, branch)));
    if (!working) {
      continue;
    }
    const pr = { number, nodeId: '', draft: false, head: branch, merged };
    await pullRequestImplementor({ github, repo, pr, agent: nothing, stopAgent: requests.stop, cwd })
      [pullRequestState(closedInput)]()
      .catch((error: unknown) => {
        onError(number, error);
      });
  }
};
