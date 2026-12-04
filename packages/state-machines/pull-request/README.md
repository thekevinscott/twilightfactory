# Pull request

Inputs:
- the pull request (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/pr/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`
- its labels, and its newest `tests.yml` run on its head (GitHub)

```mermaid
flowchart TD
    T[Tick] --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> MC{Has merge conflicts?}
    MC -- yes --> AG[[agent.md: pull request]]
    MC -- no --> NC{New comments since<br/>tf last acted on it?}
    NC -- yes --> AG
    NC -- no --> RF{Labeled run-ci and its newest<br/>own tests run failed?}
    RF -- yes --> AG
    RF -- no --> WT[WAIT]
```

"tf last acted" is the latest push or comment tf made on the PR.

A `run-ci` PR is judged by its own `tests.yml` run on its head, so a failed one blocks it until a new head passes. An agent fixes it forward; its push starts a new run (#893).

Actions:
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.

## Package

`twilight-pull-request-machine`, on the [generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `pullRequestState({ autoMerge, conflicted, newComments, ownTestsFailed })` returns `SET_TO_AUTOMERGE`, `AGENT` or `WAIT`. `newComments` means since tf last acted on the PR. `ownTestsFailed` means it is labeled `run-ci` and its newest `tests.yml` run on its head failed or timed out. `AGENT` enters the [agent machine](../agent/README.md) with the PR's parameters.
- `pullRequestMachine(inputs)` runs it over an async iterable per input.
