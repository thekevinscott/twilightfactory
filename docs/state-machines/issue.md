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
    RA -- no --> CU[CLEANUP]
    W -- no --> WT[WAIT]
    C -- no --> EP{Epic?}
    EP -- yes --> SI{Has open<br/>sub-issues?}
    SI -- yes --> WT
    SI -- no --> CL[CLOSE]
    EP -- no --> IB{Labeled claim?}
    IB -- no --> WT
    IB -- yes --> W2{Local worktree<br/>exists?}
    W2 -- no --> CW[CREATE_WORKTREE]
    W2 -- yes --> AC{Agent complete?}
    AC -- no --> AR{agent.json state<br/>is not not-started?}
    AR -- yes --> WT
    AR -- no --> CA[START_AGENT]
    AC -- yes --> HC{Has commits?}
    HC -- no --> LC{Labeled complete?}
    LC -- yes --> WT
    LC -- no --> CO[COMMENT_ON_ISSUE]
    HC -- yes --> PR{PR created?}
    PR -- no --> CP[CREATE_PR]
    PR -- yes --> WT
```

"Agent complete?" reads `state` in `agent.json`.

Actions:
- **CLOSE**: closes the epic.
- **CREATE_WORKTREE**: deterministically checks out the issue's worktree. Inside it, `.state/agent/agent.json` holds the agent's state, starting as `{ "state": "not-started", "tries": 0 }`. `state` becomes `working` once an agent picks it up and `complete` when it finishes. `.state/` is gitignored.
- **START_AGENT**: starts an agent in the worktree and increments `tries`. No limit on tries.
- **STOP_AGENT**: kills any active agent in the worktree and sets `state` to `stopped`. The next tick cleans up.
- **COMMENT_ON_ISSUE**: posts the agent's comment on the issue for it and labels the issue `complete`. Agents have no GitHub access. Kevin then closes the issue or answers.
- **CREATE_PR**: deterministically opens a PR from the worktree's branch. Its body names the issue (`Fixes #N`), so the issue closes when it merges, and auto-merge is turned on.

Open:
- How the agent hands its comment back.
- A crashed agent leaves `state` at `working`: to be handled by a separate agent machine.
- `working` and `complete` are written by the agent, or by the agent machine.
