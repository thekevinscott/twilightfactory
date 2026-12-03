# Worktree sweep

Removes worktrees under `.worktrees/` whose work is done. Runs in each closed-PR pass ([pull-request-events.md](pull-request-events.md)). Code: `sweepWorktrees`, `closedBranches`, `recentPullRequests` in `packages/twilight-factory/src/worktrees.ts`. Sweeps and main pulls run one at a time.

## Inputs

| Input | Read from |
| --- | --- |
| worktrees | `git worktree list --porcelain`; only those under the main checkout's `.worktrees/` with a branch |
| closed branches | the 100 most recently updated PRs: a branch whose newest PR is closed (merged or not) |
| pushed and merged | `refs/remotes/origin/<branch>` exists and the branch is an ancestor of `origin/main`, after `git fetch origin` |
| uncommitted | `git status --porcelain` in the worktree |
| unpushed | commits on the branch not on any remote |
| processes | any process whose cwd is in the worktree (`/proc/*/cwd`; Linux only) |
| recent activity | its last commit, index or changed files are newer than `TF_HUNG_MS` (default 20 min), as for agent worktrees |

## Decision per worktree

1. Done? Its newest PR closed, or else its branch is pushed and in `origin/main`. Otherwise: leave it, silently. A branch never pushed is new work.
2. Keep it, with a reason, if it has uncommitted changes, unpushed commits, a running process, the process check fails, or it changed within `TF_HUNG_MS`. A Claude Code subagent runs inside its parent's process, so between commands only its changes show it is there (#687).
3. Otherwise `git worktree remove`, then delete the branch (`-d` if merged, `-D` if closed unmerged). A failure at either step keeps what is left and says why.

Each result is a notice; the same line is shown once per tf session.
