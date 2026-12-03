# Pull request

Inputs:
- the pull request (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/conflict/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`

```mermaid
flowchart TD
    T[Tick] --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> MC{Has merge conflicts?}
    MC -- no --> WT[WAIT]
    MC -- yes --> AG[[agent.md: pull request]]
```

Actions:
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.
