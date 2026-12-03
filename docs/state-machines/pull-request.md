# Pull request

Inputs:
- the pull request (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/agent/agent.json` in the worktree

```mermaid
flowchart TD
    T[Tick] --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> MC{Has merge conflicts?}
    MC -- yes --> FL{Labeled fixing?}
    FL -- no --> W2{Local worktree<br/>exists?}
    W2 -- no --> CW[CREATE_WORKTREE]
    W2 -- yes --> AC{Agent complete?}
    AC -- no --> AR{agent.json state<br/>is not not-started?}
    AR -- yes --> WT
    AR -- no --> CA[START_AGENT]
    AC -- yes --> HC{Has commits?}
    HC -- no --> LC{Labeled complete?}
    LC -- yes --> WT
    LC -- no --> CO[COMMENT_ON_PR]
    HC -- yes --> PU{Pushed?}
    PU -- no --> P[PUSH]
    PU -- yes --> WT
    FL -- yes --> WT
    MC -- no --> WT[WAIT]
```

Actions:
- **CREATE_WORKTREE**, **START_AGENT**: as in [issue.md](issue.md), on the PR's branch.
- **COMMENT_ON_PR**: posts the agent's comment on the PR for it and labels the PR `complete`.
- **PUSH**: pushes the agent's commits to the PR's branch.
