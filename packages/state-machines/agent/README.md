# Agent

Runs one agent in a worktree until it has delivered. [issue](../issue/README.md) and [pull-request](../pull-request/README.md) enter it with their own parameters.

Parameters:

| | Issue | Pull request |
| --- | --- | --- |
| state file | `.state/agent/agent.json` | `.state/pr/agent.json` |
| target | the issue | the PR |
| delivered? | PR created, branch pushed? | Pushed? |
| DELIVER | CREATE_PR, or PUSH once the PR exists | PUSH |
| after DELIVER | keep the state file | delete the state file |
| also a change | — | a new commit on the PR's base while the PR conflicts |

Inputs:
- the worktree (git)
- the state file in it
- whether the agent's process is alive (OS)
- whether the other machine's agent in the same worktree is working: its state file is `working` and its process is alive (OS)
- the target's labels (GitHub)
- changes on the target: new comments and commits, not counting tf's own, and the parameter's "also a change" (GitHub)

```mermaid
flowchart TD
    E[Enter] --> W{Worktree with<br/>state file exists?}
    W -- no --> CW[CREATE_WORKTREE]
    W -- yes --> OA{Other agent working<br/>in the worktree?}
    OA -- yes --> WT
    OA -- no --> AC{state is complete?}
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

Only one agent works in a worktree at a time. The issue and pull-request machines share an issue's worktree, so each waits while the other's agent works, and two agents never mix commits on one branch (#1044).

The machine writes the state file; the agent never does. The agent writes only code and, if it has something to say, `comment.md` next to the state file.

Actions:
- **CREATE_WORKTREE**: deterministically checks out the worktree if it is missing, and writes the state file as `{ "state": "not-started", "tries": 0 }`. `.state/` is gitignored.
- **START_AGENT**: removes the target's `complete` label and any old `comment.md`, increments `tries`, then asks the Claude Code mod for the agent: a `tf-worker` subagent named `issue #N` or `pr #N` in the worktree (`.claude/agents/tf-worker.md`, #805). No limit on tries. The mod sets `state` to `working` with its Claude Code session's `pid` and `seen`, the time of the target's latest change, and to `complete` when the subagent answers. The pid stays only while the subagent the state file names (`agent`) is alive by its own transcript: the mod drops it when the subagent ends, and watches each subagent's transcript with dirsql (#1060). A subagent whose transcript is quiet for 15 minutes is asked whether it is still working; one still quiet at 20 minutes (`TF_HUNG_MS`) is taken for dead or stuck (#609): the mod stops it if it runs and drops the pid. A subagent that is stopped, errors, or whose session dies stays `working` with no live pid, so the next tick asks again. With no Claude Code session to answer, nothing starts and the next tick asks again. "Target changed since the last run?" compares the target's latest change against `seen`.
- **COMMENT**: posts `comment.md` on the target and labels the target `complete`. Agents have no GitHub access.
- **DELIVER**: the parent's action, from the table, then what the table says to do with the state file. A push rejected because the remote branch moved, or because the agent rewrote a pushed commit, gets the remote branch merged in and is pushed again; a merge that conflicts is aborted and the state file goes back to `not-started`, so the next tick restarts the agent to merge and resolve it (#1038, #1040). Once the agent has had 3 tries, tf also resets the worktree to `origin/<branch>`, so the restarted agent redoes its change on top. Once it has had 6, tf resets the worktree, leaves the state file `complete` and labels the target `complete`, so the agent stops restarting and nothing is posted. A push conflict never asks Kevin (#1042).

## API

`agentState(input)` is the decision above, as a pure function from an `AgentInput` to an `AgentState`. `agentMachine(inputs)` runs it on the generic machine ([twilight-state-machine](../state-machine/README.md)) over one async iterable per input. The caller reduces the parameters to inputs: it reads the state file at its own path into `stateFile` (`undefined` when the worktree or the file is missing), and runs its own delivered check into `delivered`. `lastChange` is the time of the target's latest change not made by tf, or of its "also a change", whichever is later. CREATE_WORKTREE, START_AGENT, COMMENT and DELIVER are tf's to carry out.
