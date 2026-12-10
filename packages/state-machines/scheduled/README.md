# Scheduled

Runs one scheduled agent: an agent defined in `agents/<name>/` that tf starts on a cron, the way it starts issue agents (#1119). It decides when a new run starts; each run is then the [agent machine](../agent/README.md)'s, entered with the scheduled parameters.

An agent is a folder:

- `agents/<name>/system.md`: the agent's brief.
- `agents/<name>/agent.json`: its config. `name` is the folder's name. `cron` is a five-field cron expression, read in UTC. `label` goes on the issues it files. `"disabled": true` keeps tf from scheduling it. `"active": false` keeps its cron from starting runs while it stays listed, as off; unset, it is active (#2347). `runs`, optional, is how many of main's last `tests.yml` runs tf fetches into the worktree for it (#1395). `workflow`, optional, names another workflow to fetch them from, such as `flaky.yml` (#1682). `"trains": true` fetches the last finished runs of `train` and the other trains (`train-<N>`, `split-*`, `fork-*`, and the old `train-fix-*`) instead of main's, from `train-tests.yml` by default, each with its branch: under trains nothing runs on main (#2087). `"runWhileFailing": true` lets it run while main's tests are failing; by default it doesn't (#1625). `"merged": true` has tf write a brief of what merged into main since the last run into the worktree (#1925). `model`, optional, names the model its subagent runs on, such as `claude-opus-5-5`, whatever model the other agents use (#1925). `dispatch`, optional, holds the inputs of `workflow`, such as `{ "n": 10 }`: tf dispatches that workflow on main in place of a cron, which the agent then doesn't need, and starts the agent on the run once it finishes (#2643).
- `agents/<name>/notes/`: optional. tf's prompt tells every agent the folder is there for its own long-running notes, committed with its work, and leaves the use to the agent (#1360).

`tf run` runs this machine on every tick, once per agent (`src/scheduled-agents.ts`, #1125).

Each agent works in `.worktrees/agent-<name>` on branch `agent-<name>`, with its state file at `.state/scheduled/agent.json`. The worktree stays between runs, so the state file is how tf knows when the agent last ran. Nothing else is stored.

Inputs:

- `agents/<name>/agent.json` (git)
- whether a run is going: the state file exists, and the run is not complete, or its pull request is still open, or it made no commits and something is left in `.state/issues/` (GitHub)
- the state file's `due`, the fire the last run answered; none when the agent never ran
- the time
- whether main's tests are failing: main's last completed `tests.yml` run did not pass (GitHub); never under trains
- `agent.json`'s `runWhileFailing` (git)
- `agent.json`'s `active` (git)
- whether a run was asked for now: the state file is there with no `due`
- with `dispatch` (#2643): the workflow's newest run on main and whether it finished (GitHub); the state file's `run`, the workflow's newest run when tf dispatched, or the run the agent last read; and when a run of `tests.yml`, `train-tests.yml` or `pr-tests.yml` last started or ended, now while one is going (GitHub); whether the workflow's newest run was cancelled, and whether its title marks it low priority (GitHub); when the newest normal run, of any workflow, waiting for a runner was created (GitHub); and the state file's `yielded`, the run tf cancelled so a normal run could go first (#2644, #2816). The GitHub inputs come from gh's watch of the repository's 100 newest runs (`runs.newest`, `runs.ci`, `runs.queued`), with no read of their own on a tick (#2652).

The machine only runs for a folder in `agents/<name>/`; a tick starts there.

```mermaid
flowchart TD
    T[agents/name/] --> R{Run going?}
    R -- yes --> A[AGENT]
    R -- no --> X{dispatch set?}
    X -- yes --> DG{Its newest run going?}
    DG -- yes --> DC{Low priority, not cancelled yet,<br/>and a normal run queued behind it?}
    DC -- yes --> C[CANCEL]
    DC -- no --> W
    DG -- no --> DY{Its newest run is the one<br/>tf cancelled?}
    DY -- yes --> DYQ{Main not failing,<br/>or runWhileFailing?}
    DYQ -- yes --> DS
    DYQ -- no --> W
    DY -- no --> DP{A newer run than<br/>the state file's run?}
    DP -- yes --> N
    DP -- no --> DI{Inactive, and no<br/>run asked for?}
    DI -- yes --> W
    DI -- no --> DF{Main failing, and not<br/>runWhileFailing?}
    DF -- yes --> W
    DF -- no --> DQ{Run asked for?}
    DQ -- yes --> DS[DISPATCH]
    DQ -- no --> DD{A day since its last run,<br/>and 30 quiet minutes on CI?}
    DD -- yes --> DS
    DD -- no --> W
    X -- no --> I{Inactive, and no<br/>run asked for?}
    I -- yes --> W
    I -- no --> F{Main failing, and not<br/>runWhileFailing?}
    F -- yes --> W
    F -- no --> D{Cron fired since<br/>the last run was due?}
    D -- yes --> N[NEW_RUN]
    D -- no --> W[WAIT]
```

Actions:

- **NEW_RUN**: checks out `.worktrees/agent-<name>` on `agent-<name>` from `origin/main`, creating it or resetting it, fetches main's last `runs` runs of `workflow`, `tests.yml` by default, or with `trains` the trains' last finished runs, into `.state/runs/` when `agent.json` asks for them, writes the merged brief into `.state/merged/` when it sets `merged`, and writes the state file as `{ "state": "not-started", "tries": 0, "due": <the cron's latest fire> }`. The next tick enters the agent machine.
- **DISPATCH**: dispatches `workflow` on main with `dispatch`'s inputs, creates the worktree when it is missing, and writes the state file's `due` as now and `run` as the workflow's newest run before the dispatch, 0 for none, and clears `yielded`. Nothing else in the worktree changes until that run finishes, when NEW_RUN fetches it with `runs` and writes the state file with `run` as the run read.
- **CANCEL**: cancels the workflow's newest run, creates the worktree when it is missing, and writes the run's ID to the state file's `yielded`, with `due` as now when the file had none (#2644).
- **AGENT**: runs the [agent machine](../agent/README.md) with the scheduled parameters. Its subagent is named `agent <name>`, and its brief is `system.md`, which the mod fetches with `tf prompt agent <name>`. Its commits go to `agent-<name>` with a force push, as each run starts the branch afresh from `main`.
- **WAIT**: nothing.

Decisions:

- A new agent, or one whose state file has no `due`, counts as due and runs once right away: with nothing stored there is no earlier run to measure from.
- A fire while a run is still going does not start a second run. Once the run finishes, the fires it missed start one run, not one each.
- An open pull request from the last run holds the next run back, so the pull-request machine and a new run never share the worktree.
- tf's sweep of merged and closed branches leaves `agent-*` worktrees alone, or the state file would go with them and the agent would run again right away.
- The agent never touches GitHub. It reports through tf: its commits become a pull request, and each file it writes to `.state/issues/` becomes an issue. When the run finishes, tf files them with `fileReportedIssues` (#1120), under `agent.json`'s `label` and naming the run; `comment.md` is never posted. A run with both opens the pull request and files the issues. A run with neither files nothing.
- The agent has no `gh`, so tf reads the GitHub data it needs through `twilight-gh` before it starts (#1395): `runs.json`, and per run `<id>/jobs.json` and `<id>/<job id>.log`. A failed fetch leaves the state file as it was, so the next tick tries the new run again. tf never reads these files back.
- The merged brief covers main's first-parent history since the last run's `due`, or the 25 hours before this run's fire when there is none. A train's merge lands each pull request it carried; any other commit on main landed without a train. tf reads the pull requests' and issues' bodies from GitHub's lists of recent ones, two reads per run, so a pull request missing from them shows its commit subject alone. `.state/merged/brief.md` ranks them: flags at level 0 or 1, state machine changes, changed or deleted specs and those without a train first, then by size, docs-only last. Each one's diff is `.state/merged/<number>.diff`.
- An agent with `"active": false` sits out its cron's fires, and the list (`tf agents`, the robot button, the review site's pane) shows it as off (#2347). Kevin turns agents on one at a time by flipping the flag. Its next fire after that starts a run. A run already going carries on.
- `tf run-agent <name>`, and Run in the robot button, still start one run of an inactive agent, so Kevin can watch one run without turning its cron on (#2347). It clears the state file's `due`, or, for an agent that never ran, makes its worktree and a state file with no `due`. A state file with no `due` is how the machine tells a run asked for from an agent that never ran, which an inactive agent doesn't start.
- An agent with `dispatch` has no cron (#2643). Kevin: "It should run the test suite `n` times. It should run under 2 conditions: at least 24 hours have passed since the last run, and > 30m have passed since the last CI run." Its last run is the later of the state file's `due` and the workflow's newest run. The last CI run is the newest start or end of a run of `tests.yml`, `train-tests.yml` (a train's "Train tests") or `pr-tests.yml`, so a run still going holds it back. A run asked for skips both conditions and dispatches at once. The agent never dispatches: tf does, then waits for the run, fetches it and starts the agent on it.
- A dispatched run is low priority (#2644, #2816). GitHub Actions has no run priority, so tf is the priority layer. Kevin: "For the low-priority ones, we monitor active or queued runs in the system, and we kill low-priority actions when queued non-low-priority runs are in the queue behind them, and immediately restart them, so they go to the back of the queue." A run is low priority when its title starts with `[low]`, which the workflow sets with `run-name:`, so the runs list alone tells the classes apart; every other run is normal. While the workflow's newest run is going or queued, is low priority, and a normal run of any workflow, created after it, waits for a runner, tf cancels it. A normal run that is going doesn't. Once the cancelled run ends, tf dispatches the workflow again right away, without waiting a day or for CI to be quiet: the cancelled run never ran. A workflow whose `run-name:` lacks `[low]` is never cancelled. It notes the run it cancelled in `yielded`, so a run that someone else cancelled, or that a job's timeout ended, is not requeued: it is read like any finished run. A run tf cancelled that finished first is read too.
- A new run of the workflow that tf didn't dispatch, such as one Kevin starts by hand, also starts the agent on it once it finishes, once tf has dispatched before.
- Cron times are UTC, so a run doesn't move with the host's time zone.
- By default a fire while main's tests are failing waits until main is green, then starts one run (#1625). An agent with `"runWhileFailing": true` runs on its cron regardless. A run already going carries on either way.
- Main counts as failing while its last completed `tests.yml` run did not pass (#1935). tf files no issue for a failing main (#1809), so the run itself is the signal. tf reads it from the main machine's inputs. Under `merge = "train"` tf runs no tests on main (#1924), so main always counts as passing (#1956).

## API

`scheduledState(input)` is the decision above, as a pure function from a `ScheduledInput` to a `ScheduledState`. `scheduledMachine(inputs)` runs it on the generic machine ([twilight-state-machine](../state-machine/README.md)). `latestFire(cron, now)` is the cron's latest fire at or before `now`, as an ISO string: NEW_RUN writes it to `due`. `nextFire(cron, now)` is its first fire after `now`, which the pane's robot button lists (#1239). Cron expressions are parsed with [cron-parser](https://www.npmjs.com/package/cron-parser).

- `cron`: `agent.json`'s `cron`.
- `running`: whether a run is going, as above.
- `due`: the state file's `due`, `undefined` when the worktree, the file or the field is missing.
- `now`: epoch milliseconds, so the machine stays pure.
- `failing`: whether main's tests are failing.
- `runWhileFailing`: `agent.json`'s `runWhileFailing`, `false` when unset.
- `active`: `agent.json`'s `active`, `true` unless set to `false`.
- `requested`: the state file is there with no `due`.
- `dispatch`: only for an agent with `dispatch`: `latest`, the workflow's newest run on main as `{ id, completed, createdAt }`, `undefined` for none; `latest.cancelled`, whether it ended cancelled; `read`, the state file's `run`; `yielded`, the state file's `yielded`; `lastCi`, when a CI run (`tests.yml`, `train-tests.yml` or `pr-tests.yml`) last started or ended, `now` while one is going; `latest.low`, whether its title starts with `[low]`; `queued`, when the newest normal run waiting for a runner was created, `undefined` for none (#2816). tf reads gh's watch for it only while the agent could start a run: when it is active, a run was asked for, or it dispatched in the last day.
