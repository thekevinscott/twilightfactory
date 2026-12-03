# Agent

Runs one agent in a worktree until it has delivered. [issue.md](../../../docs/state-machines/issue.md) and [pull-request.md](../../../docs/state-machines/pull-request.md) enter it with their own parameters.

Parameters:

| | Issue | Pull request |
| --- | --- | --- |
| state file | `.state/agent/agent.json` | `.state/pr/agent.json` |
| target | the issue | the PR |
| delivered? | PR created, branch pushed? | Pushed? |
| DELIVER | CREATE_PR, or PUSH once the PR exists | PUSH |
| after DELIVER | keep the state file | delete the state file |

Inputs:
- the worktree (git)
- the state file in it
- whether the agent's process is alive (OS)
- the target's labels (GitHub)
- changes on the target: new comments and commits, not counting tf's own (GitHub)

```mermaid
flowchart TD
    E[Enter] --> W{Worktree with<br/>state file exists?}
    W -- no --> CW[CREATE_WORKTREE]
    W -- yes --> AC{state is complete?}
    AC -- no --> NS{state is<br/>not-started?}
    NS -- yes --> SA[START_AGENT]
    NS -- no --> AL{Agent process<br/>alive?}
    AL -- yes --> WT[WAIT]
    AL -- no --> SA
    AC -- yes --> CH{Target changed<br/>since the last run?}
    CH -- yes --> SA
    CH -- no --> HC{Has commits?}
    HC -- no --> LC{Target labeled<br/>complete?}
    LC -- yes --> WT
    LC -- no --> CO[COMMENT]
    HC -- yes --> DV{Delivered?}
    DV -- no --> D[DELIVER]
    DV -- yes --> WT
```

The machine writes the state file; the agent never does. The agent writes only code and, if it has something to say, `comment.md` next to the state file.

Actions:
- **CREATE_WORKTREE**: deterministically checks out the worktree if it is missing, and writes the state file as `{ "state": "not-started", "tries": 0 }`. `.state/` is gitignored.
- **START_AGENT**: removes the target's `complete` label and any old `comment.md`, then launches the agent through a wrapper and increments `tries`. No limit on tries. The wrapper sets `state` to `working` with the agent's `pid` and `seen`, the time of the target's latest change, and to `complete` when the agent exits cleanly. An agent that exits with an error or dies stays `working` with a dead pid, so the next tick starts it again. "Target changed since the last run?" compares the target's latest change against `seen`.
- **COMMENT**: posts `comment.md` on the target and labels the target `complete`. Agents have no GitHub access.
- **DELIVER**: the parent's action, from the table, then what the table says to do with the state file.

## API

`agentState(input)` is the decision above, as a pure function from an `AgentInput` to an `AgentState`. `agentMachine(inputs)` runs it on the generic machine ([twilight-state-machine](../state-machine/README.md)) over one async iterable per input. The caller reduces the parameters to inputs: it reads the state file at its own path into `stateFile` (`undefined` when the worktree or the file is missing), and runs its own delivered check into `delivered`. `lastChange` is the time of the target's latest change not made by tf. CREATE_WORKTREE, START_AGENT, COMMENT and DELIVER are tf's to carry out.
