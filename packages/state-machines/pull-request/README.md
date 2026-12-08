# Pull request

Inputs:
- the pull request (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/pr/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`
- its labels, and its newest `tests.yml` run on its head (GitHub)
- whether an agent is working on the PR: from its start until it has delivered or commented
- whether its issue's agent is working: `.state/agent/agent.json` in the same worktree says `working`
- its merge state, auto-merge request and required checks (GitHub)
- whether `.twilightfactory.toml` sets `merge = "train"`

```mermaid
flowchart TD
    T[Tick] --> IA{Its issue's agent working<br/>and its own not?}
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
    NC -- no --> RF{Labeled run-ci and its newest<br/>own tests run failed since<br/>tf last acted on it?}
    RF -- yes --> AWM
    RF -- no --> AM{Set to auto-merge?}
    AM -- no --> TR{merge = train?}
    TR -- no --> SAM[SET_TO_AUTOMERGE]
    TR -- yes --> WT
    AM -- yes --> ST{Blocked for minutes with its<br/>required checks passing?}
    ST -- yes --> STK[STUCK]
    ST -- no --> WT[WAIT]
```

No pull request waits on Kevin. A draft counts as set to auto-merge off, so SET_TO_AUTOMERGE marks it ready and turns auto-merge on (#1233).

With `merge = "train"`, tf never turns auto-merge on: each open, non-draft pull request rides a train branch instead (#1726). On every refresh tf keeps one open train, `train/<n>`, the highest-numbered on origin, cut from main as `train/1` when there is none. It merges each pull request's head the train lacks onto the train's head, oldest pull request first, and pushes it. A head that conflicts with the train stays off it. The train is read from git alone: branch names and merge commits (#1727). Without the setting, tf behaves as before.

"tf last acted" is the latest push or comment tf made on the PR.

An issue and its pull request share one worktree, so one agent works there at a time (#1489). While the issue's agent works, the pull request starts no agent of its own and keeps auto-merge off; conflicts and comments wait until the issue's agent is done. If its own agent is already working, it keeps going and the [issue machine](../issue/README.md) waits instead.

Auto-merge is on only while no agent is working, so the PR can't merge under an agent and lose its commits (#913). A PR that needs an agent has it turned off first, and the agent starts on a later tick (#1198). Once the agent has delivered or commented and nothing else calls for one, SET_TO_AUTOMERGE turns it back on.

A `run-ci` PR is judged by its own `tests.yml` run on its head, so a failed one blocks it until a new head passes. An agent fixes it forward; its push starts a new run (#893). A failed run counts only if it finished after tf last acted, so an agent that can't fix it and finishes with nothing isn't started again on the same run. It also counts only once "Main is green" has failed the PR after that run finished: a run that fails only what main fails passes the gate and merges, so no agent starts on it (#1200).

A pull request is stuck when it isn't a draft, has auto-merge on and its required checks passing, and GitHub still reports it `BLOCKED` 10 minutes after the latest of auto-merge going on, its head commit and its last required check. Some repo rule blocks it: a ruleset, signed commits, a review. tf doesn't need to know which. STUCK does nothing on GitHub; the pane labels the pull request `stuck` (#1274).

Actions:
- **SET_TO_AUTOMERGE**: marks a draft ready, then turns on the PR's auto-merge. GitHub refuses auto-merge on a PR that can already merge (`CLEAN`, or `UNSTABLE` with optional checks failing), so that one is merged with a merge commit instead (#1375).
- **DISABLE_AUTOMERGE**: turns off the PR's auto-merge.
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.
- **STUCK**: nothing yet; the pane shows it.

## Package

`twilight-pull-request-machine`, on the [generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `pullRequestState({ agentWorking, autoMerge, conflicted, newComments, ownTestsFailed, stuck, issueAgentWorking, train })` returns `DISABLE_AUTOMERGE`, `SET_TO_AUTOMERGE`, `AGENT`, `STUCK` or `WAIT`. `newComments` means since tf last acted on the PR. `ownTestsFailed` means it is labeled `run-ci` and its newest `tests.yml` run on its head failed or timed out after tf last acted on the PR, and "Main is green" failed on its head after that run finished. `stuck` follows the rule above. `issueAgentWorking` means the issue's agent is working in the PR's worktree. `train` means `merge = "train"`; it is optional and off by default. `AGENT` enters the [agent machine](../agent/README.md) with the PR's parameters.
- `pullRequestMachine(inputs)` runs it over an async iterable per input.
