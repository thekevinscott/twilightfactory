# Agent

Runs one agent in a worktree until it has delivered. [issue.md](issue.md) and [pull-request.md](pull-request.md) enter it with their own parameters.

Parameters:

| | Issue | Pull request |
| --- | --- | --- |
| state file | `.state/agent/agent.json` | `.state/conflict/agent.json` |
| target | the issue | the PR |
| delivered? | PR created? | Pushed? |
| DELIVER | CREATE_PR | PUSH |

Inputs:
- the worktree (git)
- the state file in it
- the target's labels (GitHub)

```mermaid
flowchart TD
    E[Enter] --> W{Worktree with<br/>state file exists?}
    W -- no --> CW[CREATE_WORKTREE]
    W -- yes --> AC{state is complete?}
    AC -- no --> AR{state is not<br/>not-started?}
    AR -- yes --> WT[WAIT]
    AR -- no --> SA[START_AGENT]
    AC -- yes --> HC{Has commits?}
    HC -- no --> LC{Target labeled<br/>complete?}
    LC -- yes --> WT
    LC -- no --> CO[COMMENT]
    HC -- yes --> DV{Delivered?}
    DV -- no --> D[DELIVER]
    DV -- yes --> WT
```

Actions:
- **CREATE_WORKTREE**: deterministically checks out the worktree if it is missing, and writes the state file as `{ "state": "not-started", "tries": 0 }`. `state` becomes `working` once an agent picks it up and `complete` when it finishes. `.state/` is gitignored.
- **START_AGENT**: starts an agent in the worktree and increments `tries`. No limit on tries.
- **COMMENT**: posts the agent's comment on the target for it and labels the target `complete`. Agents have no GitHub access.
- **DELIVER**: the parent's action, from the table.

Open:
- How the agent hands its comment back.
- A crashed agent leaves `state` at `working`.
- `working` and `complete` are written by the agent, or by this machine.
- After a delivery the state file stays `complete`, so a second run on the same target (a PR's next conflict) skips the agent.
