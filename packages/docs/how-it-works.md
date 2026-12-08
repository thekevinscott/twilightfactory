# How it works

tf is a deterministic loop. About once a minute it reads GitHub and acts:

- dispatches tests on `main` when they are due;
- on a failing run, files an issue and starts the fixer on it, which fixes forward;
- turns on auto-merge for every new pull request;
- starts an agent on a pull request that conflicts or has new comments;
- cleans up worktrees of merged branches.

Run `tf` in the repository's main checkout. It opens Claude Code with tf's mod, and the mod starts the loop as a systemd user service, one per repository, that outlives the session. `tf run` runs the loop alone, with no screen.

## The state machines

State machines decide every one of those steps. On each tick a machine reads GitHub, git and the OS, returns one state, and tf acts on it. The machines only decide. Their READMEs are the source of truth:

- [System](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/system/README.md) watches CI on `main`. It dispatches a tests run when `main` has new commits and the last run is over an hour old, and files an issue when a run fails.
- [Issue](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/issue/README.md) runs one issue to a pull request. It starts an agent in `.worktrees/issue-<N>` and opens a pull request with `Fixes #N` and auto-merge on once the agent has commits.
- [Pull request](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/pull-request/README.md) runs one open pull request. It turns auto-merge on, and starts an agent when the pull request conflicts or has new comments.
- [Agent](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/agent/README.md) runs one agent in a worktree until it has delivered its commits. Agents never touch GitHub themselves; tf pushes for them.
- [Scheduled](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/scheduled/README.md) starts an agent on a cron.

## No stored state

tf stores no state. Everything is derived on each refresh from GitHub, git and the running processes, so a restart changes nothing.
