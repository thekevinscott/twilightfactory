# Issue

Inputs:
- the issue and, if it is an epic, its sub-issues (GitHub)
- its local worktree, `.worktrees/issue-<N>` (git)
- `.state/agent/agent.json` in the worktree

```mermaid
flowchart TD
    T[Tick] --> C{Issue closed?}
    C -- yes --> W{Local worktree<br/>exists?}
    W -- yes --> RA{agent.json state<br/>is working?}
    RA -- yes --> SA[STOP_AGENT]
    RA -- no --> UP{Worktree has<br/>unpushed changes?}
    UP -- yes --> WT
    UP -- no --> CU[CLEANUP]
    W -- no --> WT[WAIT]
    C -- no --> EP{Epic?}
    EP -- yes --> SI{Has open<br/>sub-issues?}
    SI -- yes --> WT
    SI -- no --> CL[CLOSE]
    EP -- no --> IB{Labeled claim?}
    IB -- no --> WT
    IB -- yes --> AG[[agent.md: issue]]
```

Actions:
- **CLOSE**: closes the epic.
- Unpushed changes in a closed issue's worktree wait: the [pull-request machine](../pull-request/README.md)'s FOLLOW_UP delivers them when the issue's PR merged, and CLEANUP's `--force` would delete them (#909).
- **STOP_AGENT**: asks the Claude Code mod to stop the issue's subagent (`issue #N`) and sets `state` to `stopped`. The next tick cleans up.
- **CREATE_PR** (the agent's DELIVER): deterministically opens a PR from the worktree's branch. Its body names the issue (`Fixes #N`), so the issue closes when it merges, and auto-merge is turned on. If the issue is labeled `red`, it also labels the PR `run-ci`, so the PR is judged by its own tests and can merge while main is failing.
- The agent's COMMENT goes on the issue. Kevin then closes it or answers.

## Package

`twilight-issue-machine`, on [the generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `issueState(input)`: the pure decision, from an `IssueInput` to an `IssueState`: `WAIT`, `STOP_AGENT`, `CLEANUP`, `CLOSE` or `AGENT`.
- `issueMachine(inputs)`: the machine, one async iterable per field of `IssueInput`.

`AGENT` is the `agent.md: issue` arm: tf runs the [agent machine](../agent/README.md) with the issue's parameters, whose DELIVER is CREATE_PR. An issue is an epic when it has any sub-issues.
