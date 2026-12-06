# Scheduled

Runs one scheduled agent: an agent defined in `agents/<name>/` that tf starts on a cron, the way it starts issue agents (#1119). It decides when a new run starts; each run is then the [agent machine](../agent/README.md)'s, entered with the scheduled parameters.

An agent is a folder:

- `agents/<name>/system.md`: the agent's brief.
- `agents/<name>/agent.json`: its config. `name` is the folder's name. `cron` is a five-field cron expression, read in UTC. `label` goes on the issues it files.

`agents/example/` is a sample.

Each agent works in `.worktrees/agent-<name>` on branch `agent-<name>`, with its state file at `.state/scheduled/agent.json`. The worktree stays between runs, so the state file is how tf knows when the agent last ran. Nothing else is stored.

Inputs:
- `agents/<name>/agent.json` (git)
- the state file in the worktree, and its `due`
- whether the run is finished: its state is `complete`, and either its pull request is no longer open, or it made no commits and nothing is left in `.state/issues/` (GitHub)
- the time

```mermaid
flowchart TD
    T[Tick] --> S{State file exists?}
    S -- no --> N[NEW_RUN]
    S -- yes --> F{Run finished?}
    F -- no --> A[AGENT]
    F -- yes --> D{Cron fired since<br/>the run was due?}
    D -- yes --> N
    D -- no --> W[WAIT]
```

Actions:
- **NEW_RUN**: checks out `.worktrees/agent-<name>` on `agent-<name>` from `origin/main`, creating it or resetting it, and writes the state file as `{ "state": "not-started", "tries": 0, "due": <the cron's latest fire> }`. The next tick enters the agent machine.
- **AGENT**: runs the [agent machine](../agent/README.md) with the scheduled parameters. Its subagent is named `agent <name>`, and its brief is `system.md`.
- **WAIT**: nothing.

Decisions:
- A new agent, or one whose state file has no `due`, runs once right away: with nothing stored there is no earlier run to measure from.
- A fire while a run is still going does not start a second run. Once the run finishes, the fires it missed start one run, not one each.
- An open pull request from the last run holds the next run back, so the pull-request machine and a new run never share the worktree.
- The agent never touches GitHub. It reports through tf: its commits become a pull request, and each file it writes to `.state/issues/` becomes an issue. When the run finishes, tf files them with `fileReportedIssues` (#1120), under `agent.json`'s `label` and with a link to the run. A run with neither files nothing.
- Cron times are UTC, so a run doesn't move with the host's time zone.

## API

`scheduledState(input)` is the decision above, as a pure function from a `ScheduledInput` to a `ScheduledState`. `scheduledMachine(inputs)` runs it on the generic machine ([twilight-state-machine](../state-machine/README.md)). `latestFire(cron, now)` is the cron's latest fire at or before `now`, as an ISO string: NEW_RUN writes it to `due`. Cron expressions are parsed with [cron-parser](https://www.npmjs.com/package/cron-parser).

- `cron`: `agent.json`'s `cron`.
- `stateFile`: the state file, `undefined` when the worktree or the file is missing.
- `finished`: whether the run is finished, as above.
- `now`: epoch milliseconds, so the machine stays pure.
