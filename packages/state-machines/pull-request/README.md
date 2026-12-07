# Pull request

Inputs:
- the pull request (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/pr/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`
- its labels, and its newest `tests.yml` run on its head (GitHub)
- whether an agent is working on the PR: from its start until it has delivered or commented

```mermaid
flowchart TD
    T[Tick] --> D{Draft?}
    D -- yes --> AP{Approved?}
    AP -- approved --> SAM
    AP -- not approved --> DW{Agent working, merge conflicts,<br/>new comments or a failed<br/>own tests run since tf last acted?}
    DW -- yes --> AG
    DW -- no --> WT
    D -- no --> AW{Agent working?}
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
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> WT[WAIT]
```

A draft waits on Kevin, but his comments on it start its agent, as do merge conflicts and a failed own tests run (#1182). Once he approves its review, SET_TO_AUTOMERGE marks it ready and turns auto-merge on (#977). A review counts when it approves, requests changes or is dismissed; the latest such review by a person decides.

"tf last acted" is the latest push or comment tf made on the PR.

Auto-merge is on only while no agent is working, so the PR can't merge under an agent and lose its commits (#913). A PR that needs an agent has it turned off first, and the agent starts on a later tick (#1198). Once the agent has delivered or commented and nothing else calls for one, SET_TO_AUTOMERGE turns it back on.

A `run-ci` PR is judged by its own `tests.yml` run on its head, so a failed one blocks it until a new head passes. An agent fixes it forward; its push starts a new run (#893). A failed run counts only if it finished after tf last acted, so an agent that can't fix it and finishes with nothing isn't started again on the same run. It also counts only once "Main is green" has failed the PR after that run finished: a run that fails only what main fails passes the gate and merges, so no agent starts on it (#1200).

Actions:
- **SET_TO_AUTOMERGE**: marks a draft ready, then turns on the PR's auto-merge.
- **DISABLE_AUTOMERGE**: turns off the PR's auto-merge.
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.

## Package

`twilight-pull-request-machine`, on the [generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `pullRequestState({ draft, approved, agentWorking, autoMerge, conflicted, newComments, ownTestsFailed })` returns `DISABLE_AUTOMERGE`, `SET_TO_AUTOMERGE`, `AGENT` or `WAIT`. `newComments` means since tf last acted on the PR. `ownTestsFailed` means it is labeled `run-ci` and its newest `tests.yml` run on its head failed or timed out after tf last acted on the PR, and "Main is green" failed on its head after that run finished. `AGENT` enters the [agent machine](../agent/README.md) with the PR's parameters.
- `pullRequestMachine(inputs)` runs it over an async iterable per input.
