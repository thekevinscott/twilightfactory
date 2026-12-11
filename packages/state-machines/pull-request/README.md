# Pull request

Inputs:

- the pull request, and whether it has merged or closed (GitHub)
- whether a fix train named it the culprit, with that run's failing tests (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/pr/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`
- whether an agent is working on the PR: from its start until it has delivered or commented
- whether its issue's agent is working: `.state/agent/agent.json` in the same worktree says `working`
- whether it is a feeder: `merge = "train"` in `.twilightfactory.toml`, and the pull request is not a train
- whether it is a train: `merge = "train"`, and the pull request is from `train` or another train's branch (`train-<N>`, `split-*`, `fork-<N>`, or the old `train-fix-<N>`) into `main`
- its merge state, auto-merge request and required checks (GitHub)

```mermaid
flowchart TD
    T[Tick] --> CL{Merged or closed?}
    CL -- yes --> CAW{Agent working?}
    CAW -- yes --> SA[STOP_AGENT]
    CAW -- no --> WT
    CL -- no --> TR{A train or fix train<br/>under merge = train?}
    TR -- yes --> WT
    TR -- no --> IA{Its issue's agent working<br/>and its own not?}
    IA -- yes --> IAM{Set to auto-merge?}
    IAM -- yes --> DAM
    IAM -- no --> WT
    IA -- no --> AW{Agent working?}
    AW -- yes --> AWM{Set to auto-merge?}
    AWM -- yes --> DAM[DISABLE_AUTOMERGE]
    AWM -- no --> AG[[agent.md: pull request]]
    AW -- no --> MC{Has merge conflicts?}
    MC -- yes --> AWM
    MC -- no --> NC{New comments since<br/>tf last acted on it?}
    NC -- yes --> AWM
    NC -- no --> CU{A fix train named it the<br/>culprit since tf last acted on it?}
    CU -- yes --> AWM
    CU -- no --> FD{A feeder under<br/>merge = train?}
    FD -- yes --> WT
    FD -- no --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> ST{Blocked for minutes with its<br/>required checks passing?}
    ST -- yes --> STK[STUCK]
    ST -- no --> WT[WAIT]
```

No pull request waits on Kevin. A draft counts as set to auto-merge off, so SET_TO_AUTOMERGE marks it ready and turns auto-merge on (#1233).

A merged or closed pull request has no more work, so tf stops an agent still working on it within one tick (#1836). It leaves the open list, so on each tick tf takes its number and branch from its local store of pull requests, the `pull_requests` table, and finds the agent by that branch's `.state/pr/agent.json`, with no GitHub read (#3388). The store catches up with GitHub on its own poll, every five minutes, so the stop can lag the close by that much. A close made while tf was down counts too (#1859). Commits the agent made that the pull request lacks are kept under `refs/tf/undelivered/<branch>`. After a merge they also go to a new pull request into `main`, whether tf stopped the agent (#1886) or it still finished with them (#1883). An agent that finished on its own after the merge, with commits that neither the pull request nor `main` has, counts as working, so STOP_AGENT delivers them too (#1894).

"tf last acted" is the latest push or comment tf made on the PR.

An issue and its pull request share one worktree, so one agent works there at a time (#1489). While the issue's agent works, the pull request starts no agent of its own and keeps auto-merge off; conflicts and comments wait until the issue's agent is done. If its own agent is already working, it keeps going and the [issue machine](../issue/README.md) waits instead.

Auto-merge is on only while no agent is working, so the PR can't merge under an agent and lose its commits (#913). A PR that needs an agent has it turned off first, and the agent starts on a later tick (#1198). Once the agent has delivered or commented and nothing else calls for one, SET_TO_AUTOMERGE turns it back on.

Under trains, a train whose run fails doesn't land. tf splits its pull requests into two fix trains, each tested with its own pull request into main, and each fix train that fails splits again. A fix train whose run fails with one pull request in it names that pull request the culprit (#1798). tf starts the pull request's agent the way it does for a conflict, and the agent's task carries the failing tests and their messages from the train's run, so the agent can check its fix with `tf test`. A verdict counts only if it came after tf last acted, so once the agent pushes, the pull request is no longer a suspect and rides the regular train (#1805).

With `merge = "train"`, a train lands each feeder pull request, not GitHub's per-PR auto-merge. tf never sets a feeder to auto-merge, and never calls one stuck for lacking the train check. Conflicts and comments still start its agent, with auto-merge turned off first if it was on (#1802). The fixer's pull request for a failing `main` is a feeder like any other (#1808).

The train's own pull request and each fix train's belong to the [train machine](../train/README.md), which rebuilds their branches from `main`. tf starts no agent on them, for conflicts, comments or anything else, and leaves their auto-merge alone, so no agent's push lands on a train being rebuilt or tested (#2005).

A pull request is stuck when it isn't a draft, has auto-merge on and its required checks passing, and GitHub still reports it `BLOCKED` 10 minutes after the latest of auto-merge going on, its head commit and its last required check. When GitHub flags no check on the head as required, every check counts as required, and a head with no checks is never stuck (#1707). Some repo rule blocks it: a ruleset, signed commits, a review. tf doesn't need to know which. STUCK does nothing on GitHub; the pane labels the pull request `stuck` (#1274).

Actions:

- **SET_TO_AUTOMERGE**: marks a draft ready, then turns on the PR's auto-merge. GitHub refuses auto-merge on a PR that can already merge (`CLEAN`, or `UNSTABLE` with optional checks failing), so that one is merged with a merge commit instead (#1375).
- **DISABLE_AUTOMERGE**: turns off the PR's auto-merge.
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.
- **STOP_AGENT**: asks the Claude Code mod to stop the pull request's subagent (`pr #N`), keeps its undelivered commits under `refs/tf/undelivered/<branch>` and sets `state` to `stopped`. When the pull request merged, it then pushes those commits to `after-pr-<N>` and opens a `Follow up #<N>` pull request into `main` with them (#1886).
- **STUCK**: nothing yet; the pane shows it.

## Package

`twilight-pull-request-machine`, on the [generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `pullRequestState({ agentWorking, autoMerge, conflicted, newComments, culprit, stuck, issueAgentWorking, feeder, train, closed })` returns `DISABLE_AUTOMERGE`, `SET_TO_AUTOMERGE`, `AGENT`, `STOP_AGENT`, `STUCK` or `WAIT`. `newComments` means since tf last acted on the PR. `culprit` means a fix train with it as its one failing pull request named it the culprit after tf last acted on it. `stuck` follows the rule above. `issueAgentWorking` means the issue's agent is working in the PR's worktree. `feeder`, optional, means `merge = "train"` is set and the PR is not a train. `train`, optional, means `merge = "train"` is set and the PR is a train or fix train. `closed`, optional, means it has merged or closed. `AGENT` enters the [agent machine](../agent/README.md) with the PR's parameters.
- `pullRequestMachine(inputs)` runs it over an async iterable per input.
