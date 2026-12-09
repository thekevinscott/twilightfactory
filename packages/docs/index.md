# Twilight Factory

Twilight factory (`tf`) runs a repository with coding agents and keeps a human out of the way. Pull requests merge by default, in batches on a train, and a failed batch splits until its culprit goes back to its agent.

## The idea

Agents write code faster than anyone can review it, and a CI run per pull request is too slow to wait on. So tf removes review and tests pull requests in batches.

- **Merge by default.** Pull requests merge without review. Bugs will merge, and they get fixed after the fact.
- **Main moves only on a green batch.** tf merges the open pull requests onto a `train` branch, and one pull request from `train` lands them on `main` together once its tests pass. No pull request lands on its own.
- **A failed batch splits.** A train whose tests fail doesn't land. tf splits its pull requests into two fix trains, each tested on its own. A half that passes lands; a half that fails splits again, until one pull request is left: the culprit.
- **The culprit goes back to its agent.** tf starts the culprit's agent with the failing tests from its run. Once the agent pushes a fix, the pull request rides the next train. Nobody reverts it.
- **One gate.** Nothing lands on `main` except a train whose tests passed. Under trains, `main` isn't tested on its own: every commit on it was tested as part of its batch.
- **Tests are the spec.** The software is shaped through tests, not code review.
- **Review applies going forward.** Feedback becomes new issues, never a block on a merged change.
- **Releases come from green commits.** Nobody downstream sees a failing `main`.

Read [how it works](/how-it-works) next, or the state machines on GitHub: [system](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/system/README.md), [issue](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/issue/README.md), [pull request](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/pull-request/README.md), [agent](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/agent/README.md), [train](https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/train/README.md).
