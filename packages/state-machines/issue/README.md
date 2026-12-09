# Issue

Inputs:

- the issue and, if it is an epic, its sub-issues (GitHub)
- its local worktree, `.worktrees/issue-<N>` (git)
- `.state/agent/agent.json` in the worktree
- the `auto-pickup` setting in `.twilightfactory/state.json`
- whether GitHub has the issue blocked by an open issue (its "blocked by" links), or its agent named an issue in `blocked-by.md` that is still open: GitHub can report the issue unblocked while that issue is open (#2162). A named issue that closes after GitHub's last count takes one off that count, since GitHub sends no event on the blocked issue when its blocker closes (#2235)
- whether its pull request's agent is working, from `.state/pr/agent.json` in the same worktree: from its start until it has delivered or commented, so the issue never pushes that agent's commits for it (#1768)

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
    EP -- no --> UW{Blocked by an open issue,<br/>or labeled icebox?}
    UW -- yes --> UA{agent.json state<br/>is working?}
    UA -- yes --> SA
    UA -- no --> WT
    UW -- no --> PA{Its pull request's<br/>agent working?}
    PA -- yes --> WT
    PA -- no --> IB{Labeled claim, or<br/>auto-pickup on?}
    IB -- no --> WT
    IB -- yes --> AG[[agent.md: issue]]
```

An issue is unworkable only when an open issue blocks it or it is labeled `icebox` (#1463). Neither `claim` nor `auto-pickup` starts an agent on it, and an agent already working on it is stopped, its worktree and commits kept, so it starts again once nothing blocks the issue (#1829). With `auto-pickup` on, every other open issue counts as claimed. Off, which is the default, only `claim` starts an agent.

With `merge = "train"`, the pull request CREATE_PR opens lands on a train, not on its own. When a failed train names it the culprit, the [pull-request machine](../pull-request/README.md) starts its agent in this same worktree (#1798).

An issue and its pull request share one worktree, so one agent works there at a time (#1489). While the pull request's agent works, the issue waits: a new comment on the issue restarts its agent once the pull request's agent is done. The [pull-request machine](../pull-request/README.md) waits the same way while the issue's agent works.

Actions:

- **CLOSE**: closes the epic.
- **STOP_AGENT**: asks the Claude Code mod to stop the issue's subagent (`issue #N`) and sets `state` to `stopped`. On a closed issue the next tick cleans up; on a blocked or iceboxed one the worktree stays.
- **CREATE_PR** (the agent's DELIVER): deterministically opens a PR from the worktree's branch. Its body names the issue (`Fixes #N`), so the issue closes when it merges, and auto-merge is turned on. With `merge = "train"` it opens ready without auto-merge: a train lands it (#1802). A branch with no diff from main fixes nothing, so its body says `Refs #N` instead and the issue stays open when it merges (#1436). A `red` issue's PR gets no label and no exemption: a train lands it like any other (#1808). Once a PR from the branch is closed unmerged, Kevin has rejected those commits: CREATE_PR never pushes them into another PR (#1103). With the issue still open, it resets the branch to `origin/main`, deletes the remote branch and restarts the agent, whose task carries the closed PR and its comments; its new commits open a new PR (#1115). Commits the agent made on top of the closed PR's were never delivered, so they move onto `origin/main` instead of going with it; ones that conflict there are kept under `refs/tf/undelivered/<branch>` (#1518).
- The agent's COMMENT posts nothing on the issue (#1463). An agent with nothing to change commits a review file instead, so CREATE_PR opens its PR and the issue closes when it merges. A blocked agent's COMMENT links the issue it waits on as blocking this one, filing it if needed, and the issue stays open and waits until nothing blocks it. An agent that ends with neither commits nor a blocker starts again, a `red` issue's fixer included: no issue rests and none waits on Kevin.

## Package

`twilight-issue-machine`, on [the generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `issueState(input)`: the pure decision; `pullRequestAgentWorking` is the pull request's agent working in the issue's worktree, from an `IssueInput` to an `IssueState`: `WAIT`, `STOP_AGENT`, `CLEANUP`, `CLOSE` or `AGENT`.
- `issueMachine(inputs)`: the machine, one async iterable per field of `IssueInput`.

`AGENT` is the `agent.md: issue` arm: tf runs the [agent machine](../agent/README.md) with the issue's parameters, whose DELIVER is CREATE_PR. An issue is an epic when it has any sub-issues.
