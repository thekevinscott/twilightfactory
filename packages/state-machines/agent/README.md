# Agent

Runs one agent in a worktree until it has delivered. [issue](../issue/README.md), [pull-request](../pull-request/README.md) and [scheduled](../scheduled/README.md) enter it with their own parameters.

Parameters:

|               | Issue                                                                                                          | Pull request                                                                        | Scheduled                                                                                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| state file    | `.state/agent/agent.json`                                                                                      | `.state/pr/agent.json`                                                              | `.state/scheduled/agent.json`                                                                                       |
| target        | the issue                                                                                                      | the PR                                                                              | none: no labels, no changes                                                                                         |
| delivered?    | PR created, branch pushed?                                                                                     | Pushed?                                                                             | PR created, branch pushed?                                                                                          |
| DELIVER       | CREATE_PR, or PUSH once the PR exists                                                                          | PUSH                                                                                | CREATE_PR from `agent-<name>`                                                                                       |
| after DELIVER | keep the state file                                                                                            | delete the state file                                                               | keep the state file                                                                                                 |
| also a change | —                                                                                                              | a new commit on the PR's base while the PR conflicts, or its backoff ending (#1865) | —                                                                                                                   |
| change first  | yes: a change on the target starts the agent again before DELIVER (#2012)                                      | no: DELIVER first (#1548)                                                           | —                                                                                                                   |
| COMMENT       | posts nothing: a blocked agent's issue gets a blocked-by link and stays open; otherwise the agent starts again | posts on the PR                                                                     | files each `.state/issues/*.md` with `fileReportedIssues` (#1120), under `agent.json`'s `label` and linking the run |

Inputs:

- the worktree (git)
- the state file in it
- whether the agent's process is alive (OS)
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
    AC -- yes --> CF{Change first, and target<br/>changed since the last run?}
    CF -- yes --> SA
    CF -- no --> UC{Commits not<br/>delivered?}
    UC -- yes --> D[DELIVER]
    UC -- no --> CH{Target changed<br/>since the last run?}
    CH -- yes --> SA
    CH -- no --> HC{Has commits?}
    HC -- no --> LC{Comment posted?}
    LC -- yes --> WT
    LC -- no --> CO[COMMENT]
    HC -- yes --> WT
```

An agent's commits are pushed once it finishes, not as they land: the fixer's push-as-you-go is gone with the failing-main issue (#1809).

Under `merge = "train"`, a pull request named the culprit of a failed train starts its agent like a conflict does. The agent's task carries the train's failing tests, and its push takes the pull request back onto the regular train (#1805).

A pull request's agent that finished with nothing while the pull request still conflicts starts again once a backoff has passed since it finished, even if its base hasn't moved: its merge may have failed, as when a hook refused its commit (#1865). The backoff is 30 minutes, doubling with each try up to 8 hours, from the state file's last write, so an agent that can't resolve the conflict doesn't comment every half hour.

A finished agent's commits are delivered before a change on the target starts it again, so a restart never throws away committed work (#1548). An issue's agent is the exception: a comment that lands on the issue while it works starts it again before its commits are delivered, or the pull request could merge and close the issue before the comment reached an agent (#2012). The restarted agent keeps its commits: tf-worker refuses a reset that drops one not on origin (#1551).

The machine writes the state file; the agent never does. A pull request's agent writes code and, if it has something to say, `comment.md` next to the state file. An issue's agent never comments (#1463): with nothing to change it commits a review file, which its pull request merges and so closes the issue. One that is blocked writes `blocked-by.md` there instead: `#N` for the issue it waits on, or a title line and body for tf to file. "Comment posted?" reads `finished` in the state file. There is no `complete` label, and no issue rests: an issue's agent that ends with no commits and no blocker starts again (#1463).

Actions:

- **CREATE_WORKTREE**: deterministically checks out the worktree if it is missing, writes the state file as `{ "state": "not-started", "tries": 0 }`, and runs `worktree_setup` from `.twilightfactory.toml` in it, such as the repo's install (#1265). A setup that fails still starts the agent. `.state/` is gitignored.
- **START_AGENT**: starts in one worktree run one at a time, and one that finds another agent's state file there saying `working` starts nothing, so an issue's agent and its pull request's never both start in the same tick (#1499). Otherwise it removes any old `comment.md` and `blocked-by.md` and drops `finished`, fast-forwards a worktree with no commits of its own to `origin/<from>`, except a fixer's, which stays on the commit `main` failed on (#2464), increments `tries`, then asks the Claude Code mod for the agent: a `tf-worker` subagent named `issue #N` or `pr #N` in the worktree (#805). The mod registers the `tf-worker` agent type itself from `packages/twilight-factory/mod/worker/`, so it starts in any repository (#1330). Every start is a fresh subagent; none resumes an earlier one (#1809). No limit on tries. The mod starts one subagent per name at a time: a start asked again while the first is still starting, as when the loop's wait for `working` runs out while GitHub is slow, starts nothing (#1854). While it asks, the mod keeps its session's pid as `starting` in the state file, so the review site's pane shows the agent as soon as the mod's does; it drops it when it marks the run `working` or the ask fails (#2283). The machine reads nothing from it. The mod sets `state` to `working` with its Claude Code session's `pid` and `seen`, the time of the target's latest change, and to `complete` when the subagent answers. A subagent of that name already running, such as one the orchestrator started in the main checkout, is taken over, and its answer still marks this worktree's state file (#1990). The pid stays only while the subagent the state file names (`agent`) is alive by its own transcript: the mod drops it when the subagent ends, and watches each subagent's transcript with dirsql (#1060). When a subagent tf started in a worktree ends, the mod stops every process running in that worktree or started from a file in it, such as a loop an agent ran from its build while in `/tmp`, so nothing an agent started outlives it (#3701). A subagent whose transcript is quiet for 15 minutes is asked whether it is still working; one still quiet at 20 minutes (`TF_HUNG_MS`) is taken for dead or stuck (#609): the mod stops it if it runs and drops the pid. A subagent that is stopped, errors, or whose session dies stays `working` with no live pid, so the next tick asks again. With no Claude Code session to answer, nothing starts and the next tick asks again. "Target changed since the last run?" compares the target's latest change against `seen`. `tf claim` on an issue whose state file says `finished` comments on it, so its finished agent starts again (#1164). One whose agent is `complete` with its pull request still open, such as a failing-main fix, comments on the pull request instead, so the pull request's agent starts again; nothing is posted while either agent works (#1668). The pane's `a` key starts its agent itself, so its claim (`--started`) posts nothing, or tf would start the agent again once it ends (#1250); the mod drops `finished` when it marks the run `working`. When Claude Code refuses the subagent, the mod keeps the refusal's kind and text as `refusal` in the state file, which `tf state --json` shows on the issue and the pane does not; the next start drops it (#1293). An agent refused a tool call never waits for an answer: it finishes, with its commits, or on a pull request with a `comment.md` that says what was refused, so tf delivers or posts it like any finished agent instead of taking it for hung and restarting it into the same refusal (#1373).
- **COMMENT**: for a pull request, posts `comment.md` on it and sets `finished` in the state file. For an issue, posts nothing and sets the state file back to `not-started`. With `blocked-by.md`, tf first links that issue as blocking the target, filing it if it is not a `#N`: the issue waits while blocked, then starts its agent again. Without it, the agent starts again on the next tick. Agents have no GitHub access.
- **DELIVER**: the parent's action, from the table, then what the table says to do with the state file. A push rejected because the remote branch moved, or because the agent rewrote a pushed commit, gets the remote branch merged in and is pushed again; a merge that conflicts is aborted and the state file goes back to `not-started`, so the next tick restarts the agent to merge and resolve it (#1038, #1040). Once the agent has had 3 tries, tf also resets the worktree to `origin/<branch>`, or `origin/<from>` for a branch never pushed, so the restarted agent redoes its change on top. Once it has had 6, tf resets the worktree and leaves the state file `complete` with `finished`, so the agent stops restarting and nothing is posted. A push conflict never asks Kevin (#1042). A push refused for any other reason, such as by a `pre-push` hook, takes the same path, and tf keeps git's output as `refused` in the state file; the restarted agent's prompt carries it so the agent can fix its commits (#1271). A delivered push drops `refused`. A push that never reaches the remote, such as offline, still fails the tick. A pull request's DELIVER first checks whether the pull request has merged: a push to a merged pull request's branch leaves it merged at its old head, so tf leaves that branch alone (#1806). It pushes the commits to `after-pr-<N>` and opens a pull request of their own into `main` instead (#1883).

## API

`agentState(input)` is the decision above, as a pure function from an `AgentInput` to an `AgentState`. `agentMachine(inputs)` runs it on the generic machine ([twilight-state-machine](../state-machine/README.md)) over one async iterable per input. The caller reduces the parameters to inputs: it reads the state file at its own path into `stateFile` (`undefined` when the worktree or the file is missing), and runs its own delivered check into `delivered`. `lastChange` is the time of the target's latest change not made by tf, or of its "also a change", whichever is later. `restartBeforeDelivery` is the "change first" parameter. CREATE_WORKTREE, START_AGENT, COMMENT and DELIVER are tf's to carry out.
