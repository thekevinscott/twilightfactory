# How it works

tf is a deterministic loop. About once a minute it reads GitHub and acts:

- builds the train from the open pull requests, and keeps one pull request from `train` into `main` with auto-merge on;
- splits a failed train into fix trains, and hands the culprit back to its agent;
- starts an agent on a pull request that conflicts or has new comments;
- cleans up worktrees of merged branches.

Under trains, tf doesn't test `main` on its own. A train's tests are the run that counts, and `main` only moves when one passes.

Run `tf` in the repository's main checkout. It opens Claude Code with tf's mod, and the mod starts the loop as a systemd user service, one per repository, that outlives the session. `tf run` runs the loop alone, with no screen.

## The state machines

State machines decide every one of those steps. On each tick a machine reads GitHub, git and the OS, returns one state, and tf acts on it. The machines only decide. Their READMEs are the source of truth:

- [Train](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/train/README.md) builds `train` from `main` by merging in each open pull request that doesn't conflict, opens one pull request from `train` into `main` with auto-merge on, and tests it. GitHub lands a green train with a merge commit. A failed one splits into two fix trains, each with its own pull request into `main`, and splits again until a fix train of one pull request names it the culprit.
- [System](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/system/README.md) watches CI on `main` for a repository that doesn't merge by train. Under trains it dispatches nothing.
- [Issue](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/issue/README.md) runs one issue to a pull request. It starts an agent in `.worktrees/issue-<N>` and opens a pull request with `Fixes #N` once the agent has commits. A train lands it.
- [Pull request](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/pull-request/README.md) runs one open pull request. It starts an agent when the pull request conflicts, has new comments, or is a failed train's culprit, with that train's failing tests in its task.
- [Agent](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/agent/README.md) runs one agent in a worktree until it has delivered its commits. Agents never touch GitHub themselves; tf pushes for them.
- [Scheduled](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/scheduled/README.md) starts an agent on a cron.

## No stored state

tf stores no state. Everything is derived on each refresh from GitHub, git and the running processes, so a restart changes nothing.
