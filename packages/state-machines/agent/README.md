# Agent

Runs one agent in a worktree until it has delivered. [issue](../issue/README.md) and [pull-request](../pull-request/README.md) enter it with their own parameters.

Parameters:

| | Issue | Pull request |
| --- | --- | --- |
| state file | `.state/agent/agent.json` | `.state/pr/agent.json` |
| target | the issue | the PR |
| delivered? | PR created, branch pushed? | Pushed? |
| ready to deliver? | `summary.md` is one paragraph of 1 to 300 characters | always |
| DELIVER | CREATE_PR, or PUSH once the PR exists | PUSH |
| after DELIVER | keep the state file | delete the state file |
| also a change | — | a new commit on the PR's base while the PR conflicts |

Inputs:
- the worktree (git)
- the state file in it
- whether the agent's process is alive (OS)
- the target's labels (GitHub)
- whether the agent left what DELIVER needs: the parameter's "ready to deliver?" (the worktree)
- changes on the target: new comments and commits, not counting tf's own, and the parameter's "also a change" (GitHub)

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
    DV -- no --> RD{Ready to<br/>deliver?}
    RD -- yes --> D[DELIVER]
    RD -- no --> SA
    DV -- yes --> WT
```

The machine writes the state file; the agent never does. The agent writes only code and, next to the state file, `comment.md` if it has something to say and, for an issue, `summary.md` (#251).

Actions:
- **CREATE_WORKTREE**: deterministically checks out the worktree if it is missing, and writes the state file as `{ "state": "not-started", "tries": 0 }`. `.state/` is gitignored.
- **START_AGENT**: removes the target's `complete` label and any old `comment.md`, increments `tries`, then asks the Claude Code mod for the agent: a `tf-worker` subagent named `issue #N` or `pr #N` in the worktree (`.claude/agents/tf-worker.md`, #805). No limit on tries. The mod sets `state` to `working` with its Claude Code session's `pid` and `seen`, the time of the target's latest change, and to `complete` when the subagent answers. A subagent that is stopped, errors, or whose session dies stays `working` with no live pid, so the next tick asks again. The mod stops a subagent that has made no model request for 20 minutes (`TF_HUNG_MS`), taking it for dead or stuck (#609). With no Claude Code session to answer, nothing starts and the next tick asks again. "Target changed since the last run?" compares the target's latest change against `seen`.
- **COMMENT**: posts `comment.md` on the target and labels the target `complete`. Agents have no GitHub access.
- **DELIVER**: the parent's action, from the table, then what the table says to do with the state file. CREATE_PR opens the PR's body with `summary.md`, then the commit subjects and `Fixes #N`. An agent that finished with commits but no ready summary is started again, with no limit, like any other try.

## API

`agentState(input)` is the decision above, as a pure function from an `AgentInput` to an `AgentState`. `agentMachine(inputs)` runs it on the generic machine ([twilight-state-machine](../state-machine/README.md)) over one async iterable per input. The caller reduces the parameters to inputs: it reads the state file at its own path into `stateFile` (`undefined` when the worktree or the file is missing), and runs its own delivered and ready checks into `delivered` and `ready`. `lastChange` is the time of the target's latest change not made by tf, or of its "also a change", whichever is later. CREATE_WORKTREE, START_AGENT, COMMENT and DELIVER are tf's to carry out.
