# Pull request

Inputs:
- the pull request (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/pr/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`
- whether an agent is working on the PR: from its start until it has delivered or commented

```mermaid
flowchart TD
    T[Tick] --> D{Draft?}
    D -- yes --> AP{Kevin's latest review<br/>approves it?}
    AP -- yes --> MR[MARK_READY]
    AP -- no --> WT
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
    NC -- no --> WT[WAIT]
```

A draft waits on Kevin. Approving its review marks it ready, and from the next tick it takes the path below (#977). A review counts when it approves, requests changes or is dismissed; the latest such review by a person decides.

"tf last acted" is the latest push or comment tf made on the PR.

Auto-merge is on only while no agent is working, so the PR can't merge under an agent and lose its commits (#913). Once the agent has delivered or commented, SET_TO_AUTOMERGE turns it back on.

Actions:
- **MARK_READY**: marks the draft ready for review.
- **DISABLE_AUTOMERGE**: turns off the PR's auto-merge.
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.

## Package

`twilight-pull-request-machine`, on the [generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `pullRequestState({ draft, approved, agentWorking, autoMerge, conflicted, newComments })` returns `MARK_READY`, `DISABLE_AUTOMERGE`, `SET_TO_AUTOMERGE`, `AGENT` or `WAIT`. `newComments` means since tf last acted on the PR. `AGENT` enters the [agent machine](../agent/README.md) with the PR's parameters.
- `pullRequestMachine(inputs)` runs it over an async iterable per input.
