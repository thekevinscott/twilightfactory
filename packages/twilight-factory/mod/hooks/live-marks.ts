import type { Issue } from '../types';

// Which rows the session's live agents mark, and where an agent can start. The review site's browser copy of the pane
// imports this module too, with the live agents tf's loop serves, so it may import no part of Claude Code's engine (#2144).

// An agent at work, as Claude Code's agent list holds it or tf's loop serves it to the review site (#2144).
export interface LiveAgent {
  cwd: string;
  description: string;
}

// The issue's agent works in the issue's worktree, as tf's do, or its description names the issue.
// An agent the orchestrator starts reports the session's folder as its cwd, whatever worktree it works in (#685).
export const owns =
  (issue: number) =>
  ({ cwd, description }: LiveAgent) =>
    cwd.endsWith(`/.worktrees/issue-${issue}`) || new RegExp(`(?:#|\\bissue[- ]?)${issue}(?!\\d)`, 'i').test(description);

// The dot spins exactly while a live agent owns the issue or its pull request, whatever the row's emoji (#995).
export const spins = (live: LiveAgent[]) => (issue: Issue) =>
  issue.state === 'open' && live.some(agent => [issue.number, ...(issue.pullRequests ?? [])].some(number => owns(number)(agent)));

// An open issue or sub-issue with one of the session's agents at work on it shows a robot (#659, #682).
// The mod starts each as `issue #N`.
export const markAtWork =
  (live: LiveAgent[]) =>
  (issue: Issue): Issue => {
    const subIssues = issue.subIssues?.map(markAtWork(live));
    const marked = subIssues ? { ...issue, subIssues } : issue;
    return issue.state === 'open' && live.some(({ description }) => description === `issue #${issue.number}`) ? { ...marked, atWork: true as const } : marked;
  };

// An agent can usefully start on an open issue with none at work on it and no open pull request that closes it:
// tf's pull-request machine starts the agents on those (#938). Never on an epic: agents work its sub-issues (#1028).
export const canStart = (issues: Issue[], number: number, working: boolean) => {
  const issue = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(listed => listed.number === number);
  const epic = (issue?.subIssues ?? []).length > 0;
  return issue?.state === 'open' && !epic && (issue.pullRequests ?? []).length === 0 && !working;
};
