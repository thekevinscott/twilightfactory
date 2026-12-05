# Pull request

Inputs:
- the pull request (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/pr/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`
- its labels, and its newest `tests.yml` run on its head (GitHub)
- its mergeable state and when it last changed (GitHub)
- whether an agent is working on the PR: from its start until it has delivered or commented

```mermaid
flowchart TD
    T[Tick] --> D{Draft?}
    D -- approved --> SAM
    D -- not approved --> WT
    D -- no --> AW{Agent working?}
    AW -- yes --> AWM{Set to auto-merge?}
    AWM -- yes --> DAM[DISABLE_AUTOMERGE]
    AWM -- no --> AG
    AW -- no --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> MC{Has merge conflicts?}
    MC -- yes --> AG[[agent.md: pull request]]
    MC -- no --> NC{New comments since<br/>tf last acted on it?}
    NC -- yes --> AG
    NC -- no --> RF{Labeled run-ci and its newest<br/>own tests run failed since<br/>tf last acted on it?}
    RF -- yes --> AG
    RF -- no --> ST{Clean, yet unmerged and<br/>untouched for 15 minutes?}
    ST -- yes --> MG[MERGE]
    ST -- no --> WT[WAIT]
```

A draft waits on Kevin. Once he approves its review, SET_TO_AUTOMERGE marks it ready and turns auto-merge on (#977). A review counts when it approves, requests changes or is dismissed; the latest such review by a person decides.

"tf last acted" is the latest push or comment tf made on the PR.

Auto-merge is on only while no agent is working, so the PR can't merge under an agent and lose its commits (#913). Once the agent has delivered or commented, SET_TO_AUTOMERGE turns it back on.

A `run-ci` PR is judged by its own `tests.yml` run on its head, so a failed one blocks it until a new head passes. An agent fixes it forward; its push starts a new run (#893). A failed run counts only if it finished after tf last acted, so an agent that can't fix it and finishes with nothing isn't started again on the same run.

GitHub's auto-merge can leave a clean PR unmerged for hours (#1050). Once GitHub calls it clean and it hasn't changed for 15 minutes, MERGE merges it directly. "Changed" is the PR's `updated_at`.

Actions:
- **SET_TO_AUTOMERGE**: marks a draft ready, then turns on the PR's auto-merge.
- **DISABLE_AUTOMERGE**: turns off the PR's auto-merge.
- **MERGE**: merges the PR with a merge commit.
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.

## Package

`twilight-pull-request-machine`, on the [generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `pullRequestState({ draft, approved, agentWorking, autoMerge, conflicted, newComments, ownTestsFailed, stuck })` returns `DISABLE_AUTOMERGE`, `SET_TO_AUTOMERGE`, `AGENT`, `MERGE` or `WAIT`. `newComments` means since tf last acted on the PR. `ownTestsFailed` means it is labeled `run-ci` and its newest `tests.yml` run on its head failed or timed out after tf last acted on the PR. `stuck` means GitHub calls it clean and it hasn't changed for 15 minutes. `AGENT` enters the [agent machine](../agent/README.md) with the PR's parameters.
- `pullRequestMachine(inputs)` runs it over an async iterable per input.
