# Twilight Factory

Twilight factory (`tf`) runs a repository with coding agents and keeps a human out of the way. Pull requests merge by default, `main` is tested after the fact, and a failing run gets fixed forward.

## The idea

Agents write code faster than anyone can review it, and a CI run per pull request is too slow to wait on. So tf removes both gates.

- **Merge by default.** Pull requests merge without review and without waiting for tests. Bugs will merge, and they get fixed after the fact.
- **CI runs on `main`, on a timer.** When a run fails, tf files an issue and starts a fixer agent on it, which finds the breaking change and fixes forward. There is no rollback.
- **One gate.** Nothing merges while `main` is failing. Work stacks up and clears once `main` is green: a run on `main` passes, or the merged fix's own run passed and nothing has merged since.
- **Tests are the spec.** The software is shaped through tests, not code review.
- **Review applies going forward.** Feedback becomes new issues, never a block on a merged change.
- **Releases come from green commits.** Nobody downstream sees a failing `main`.

Read [how it works](/how-it-works) next, or the state machines on GitHub: [system](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/system/README.md), [issue](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/issue/README.md), [pull request](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/pull-request/README.md), [agent](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/agent/README.md).
