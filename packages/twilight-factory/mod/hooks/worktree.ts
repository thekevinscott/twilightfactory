// Every worktree for issue N is .worktrees/issue-<N> on branch issue-<N>, as in tf's agent-worktree.ts (#701).
// The mod can't import tf's source, so this is the one copy on its side.

export const issueBranch = (issue: number) => `issue-${issue}`;

export const issueWorktree = (top: string, issue: number) => `${top}/.worktrees/${issueBranch(issue)}`;

export const ISSUE_WORKTREE = /\/\.worktrees\/issue-(?<issue>\d+)$/;
