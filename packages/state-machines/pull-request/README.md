# Pull request

Runs each open pull request, and each merged one whose worktree is still there.

Inputs:
- the pull request (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/pr/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`
- whether the agent's process is alive (OS)

```mermaid
flowchart TD
    T[Tick] --> MG{Merged?}
    MG -- yes --> UP{Worktree has<br/>unpushed changes?}
    UP -- no --> WT
    UP -- yes --> AW{An agent still<br/>working in it?}
    AW -- yes --> WT
    AW -- no --> FU[FOLLOW_UP]
    MG -- no --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> MC{Has merge conflicts?}
    MC -- yes --> AG[[agent.md: pull request]]
    MC -- no --> NC{New comments since<br/>tf last acted on it?}
    NC -- yes --> AG
    NC -- no --> WT[WAIT]
```

"tf last acted" is the latest push or comment tf made on the PR. "Unpushed changes" are commits on the worktree's branch that no remote has and whose diff against main is not empty, such as an agent's commits that landed after the PR merged (#909). "An agent still working" is either state file in the worktree saying `working` with a live pid; it gets to finish, so its last commits go out too.

Actions:
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.
- **FOLLOW_UP**: pushes the worktree's branch and opens a new PR from it, with auto-merge on. Its body says it follows up the merged PR and `Refs` the issue the merged PR fixed. The new PR is open, so this machine runs it from then on, and the merged one waits.

## Package

`twilight-pull-request-machine`, on the [generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `pullRequestState({ merged, unpushed, agentWorking, autoMerge, conflicted, newComments })` returns `SET_TO_AUTOMERGE`, `AGENT`, `FOLLOW_UP` or `WAIT`. `newComments` means since tf last acted on the PR. `AGENT` enters the [agent machine](../agent/README.md) with the PR's parameters.
- `pullRequestMachine(inputs)` runs it over an async iterable per input.
