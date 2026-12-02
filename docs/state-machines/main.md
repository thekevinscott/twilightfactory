# Main machine

Decides whether tf dispatches tests on `main`, files a red issue, or waits. It reruns when its runs, `main`'s head or the red issues change, and every `refresh_ms` (default a minute) for the clock ([listeners.md](listeners.md)). It reads GitHub only and stores nothing. Code: `packages/state-machine/src/state.ts`; what tf does on each state: `packages/twilight-factory/src/current-state.ts` (`currentState`), run from `extension.ts`. Changes need Kevin's approval (see `AGENTS.md`).

## Inputs

Each is read only when the state depends on it.

| Input | Read from |
| --- | --- |
| `lastRun` | newest `tests.yml` run on `main`, skipping cancelled and skipped runs; a job timeout reads as `timed_out` (`GET /actions/workflows/tests.yml/runs`, plus job annotations for cancelled runs) |
| `lastMeasuredRun` | newest of those whose title says `(measured)` |
| `head` | `main`'s head commit (`GET /commits/HEAD`) |
| `openRedIssue` | an open issue labeled `red` (`GET /issues?labels=red`) |
| `fixPassed` | `head` is the latest fix's code and the fix's own run passed: the most recently merged PR labeled `run-ci` (`GET /pulls?state=closed`), whose head has `head`'s tree (`GET /git/commits/<sha>`) and whose newest `tests.yml` run succeeded (`GET /actions/workflows/tests.yml/runs?head_sha=<sha>`) |
| `now` | the clock |
| `interval` | `interval_ms` in `.twilightfactory.toml`; default an hour |
| `measuredInterval` | `measured_interval_ms` in `.twilightfactory.toml`; default a day |

A run is red when it concluded `failure` or `timed_out`.

Both intervals are in milliseconds and are not validated; tf assumes `measured_interval_ms` is longer than `interval_ms` and a multiple of it.

```toml
interval_ms = 3600000            # 1h
measured_interval_ms = 86400000  # 1 day
```

## States and transitions

Checked in this order; the first match wins.

1. No `lastRun`: **GO_MEASURED**.
2. `lastRun` not completed: **STOP** (tests running).
3. `lastRun` red:
   - `head` moved past it (only the fix can merge while main is red): **GO_MEASURED** if `lastMeasuredRun` is red; else **STOP** if `fixPassed` (the fix's own full run already tested this code, so main counts as green, #498); else **GO_PLAIN**.
   - `head` unchanged and a red issue is open: **STOP** (fixing; the fixer takes over).
   - `head` unchanged and no red issue: **FILE_ISSUE**.
4. `lastRun` green and younger than `interval`: **STOP**.
5. `lastMeasuredRun` red (a plain run confirmed the fix): **GO_MEASURED**.
6. `head` equals `lastRun`'s head: **STOP**.
7. No `lastMeasuredRun`, or it is `measuredInterval` old or more: **GO_MEASURED**.
8. Otherwise: **GO_PLAIN**.

## What tf does

- **GO_PLAIN / GO_MEASURED**: dispatches `tests.yml` on `main` with that kind, then sets the commit status `tf/tests` (pending) on the head. Before dispatching it reads the head's statuses: a `tf/tests` status younger than 5 minutes means tf already dispatched and GitHub has not listed the run yet, so it waits. An older one with the state still GO means the dispatch was lost, so tf dispatches again.
- **FILE_ISSUE**: starts the fixer, which files the red issue.
- **STOP**: nothing on `main`. With a red issue open, tf tends the fixer.
- Every refresh: labels `run-ci` on open PRs that close an open red issue.

Manual runs from the status menu dispatch without the status.
