# Issue

Inputs:
- the issue and, if it is an epic, its sub-issues (GitHub)
- its local worktree, `.worktrees/issue-<N>` (git)
- `.state/agent/agent.json` in the worktree
- the `auto-pickup` setting in `.twilightfactory/state.json`
- for a sub-issue: whether its epic is labeled `claim`, and how many open siblings it waits on (GitHub's blocked-by relation, or its body naming them)

```mermaid
flowchart TD
    T[Tick] --> C{Issue closed?}
    C -- yes --> W{Local worktree<br/>exists?}
    W -- yes --> RA{agent.json state<br/>is working?}
    RA -- yes --> SA[STOP_AGENT]
    RA -- no --> CU[CLEANUP]
    W -- no --> WT[WAIT]
    C -- no --> EP{Epic?}
    EP -- yes --> SI{Has open<br/>sub-issues?}
    SI -- yes --> WT
    SI -- no --> CL[CLOSE]
    EP -- no --> IB{Labeled claim?}
    IB -- no --> EC{Its epic<br/>labeled claim?}
    EC -- yes --> BL{Waits on an open<br/>sibling?}
    BL -- yes --> WT
    BL -- no --> AG
    EC -- no --> AP{auto-pickup on and<br/>not labeled icebox?}
    AP -- no --> WT
    AP -- yes --> AG
    IB -- yes --> AG[[agent.md: issue]]
```

With `auto-pickup` on, every open issue counts as claimed except one labeled `icebox`. Off, which is the default, only `claim` starts an agent.

`claim` on an epic starts its open sub-issues. A sub-issue that waits on an open sibling starts once that sibling closes, which its PR's merge does. A sub-issue labeled `claim` itself starts at once.

Actions:
- **CLOSE**: closes the epic.
- **STOP_AGENT**: asks the Claude Code mod to stop the issue's subagent (`issue #N`) and sets `state` to `stopped`. The next tick cleans up.
- **CREATE_PR** (the agent's DELIVER): deterministically opens a PR from the worktree's branch. Its body names the issue (`Fixes #N`), so the issue closes when it merges, and auto-merge is turned on. If the issue is labeled `red`, it also labels the PR `run-ci`, so the PR is judged by its own tests and can merge while main is failing. Once a PR from the branch is closed unmerged, Kevin has rejected those commits: CREATE_PR never pushes them into another PR (#1103). With the issue still open, it resets the branch to `origin/main`, deletes the remote branch and restarts the agent, whose task carries the closed PR and its comments; its new commits open a new PR (#1115).
- The agent's COMMENT goes on the issue. Kevin then closes it or answers.
- On a `red` issue, that COMMENT also asks for Kevin: a fixer that ends with no fix leaves main failing, so tf's pane shows the fixer as waiting on him (phase `question`) instead of done.

## Package

`twilight-issue-machine`, on [the generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `issueState(input)`: the pure decision, from an `IssueInput` to an `IssueState`: `WAIT`, `STOP_AGENT`, `CLEANUP`, `CLOSE` or `AGENT`.
- `issueMachine(inputs)`: the machine, one async iterable per field of `IssueInput`.

`AGENT` is the `agent.md: issue` arm: tf runs the [agent machine](../agent/README.md) with the issue's parameters, whose DELIVER is CREATE_PR. An issue is an epic when it has any sub-issues.
