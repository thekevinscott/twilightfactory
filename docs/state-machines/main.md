# Main machine

Decides, about once a minute, whether tf dispatches tests on `main`, files a red issue, or waits. It reads GitHub only and stores nothing. Code: `packages/state-machine/src/state.ts`; what tf does on each state: `packages/twilight-factory/src/extension.ts` (`currentState`). Changes need Kevin's approval (see `AGENTS.md`).

## Inputs

Each is read only when the state depends on it.

| Input | Read from |
| --- | --- |
| `lastRun` | newest `tests.yml` run on `main`, skipping cancelled and skipped runs; a job timeout reads as `timed_out` (`GET /actions/workflows/tests.yml/runs`, plus job annotations for cancelled runs) |
| `lastMeasuredRun` | newest of those whose title says `(measured)` |
| `head` | `main`'s head commit (`GET /commits/HEAD`) |
| `openRedIssue` | an open issue labeled `red` (`GET /issues?labels=red`) |
| `passedElsewhere` | a `tests.yml` run of the same kind as `lastRun`, on any branch, that passed on `lastRun`'s code: its commit, or a parent with the same tree, such as the head of the branch a merge commit brought in while it was up to date with `main` (`GET /git/commits/{sha}`, `GET /actions/workflows/tests.yml/runs?head_sha=`). `pr-tests.yml` runs don't count: they run only the specs a diff touches. A failed lookup reads as no, except the rate limit (`gh.passedElsewhere`) |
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
   - `head` moved past it (only the fix can merge while main is red): **GO_MEASURED** if `lastMeasuredRun` is red, else **GO_PLAIN**.
   - `head` unchanged and a red issue is open: **STOP** (fixing; the fixer takes over).
   - `head` unchanged, no red issue, and `passedElsewhere`: **FILE_FLAKE** (#437).
   - `head` unchanged and no red issue: **FILE_ISSUE**.
4. `lastRun` green and younger than `interval`: **STOP**.
5. `lastMeasuredRun` red (a plain run confirmed the fix): **GO_MEASURED**.
6. `head` equals `lastRun`'s head: **STOP**.
7. No `lastMeasuredRun`, or it is `measuredInterval` old or more: **GO_MEASURED**.
8. Otherwise: **GO_PLAIN**.

## What tf does

- **GO_PLAIN / GO_MEASURED**: dispatches `tests.yml` on `main` with that kind, then sets the commit status `tf/tests` (pending) on the head. Before dispatching it reads the head's statuses: a `tf/tests` status younger than 5 minutes means tf already dispatched and GitHub has not listed the run yet, so it waits. An older one with the state still GO means the dispatch was lost, so tf dispatches again.
- **FILE_ISSUE**: starts the fixer, which files the red issue.
- **FILE_FLAKE**: starts the fixer with both runs and tells it the failure is a flake: it files the red issue as `Flake: <test>`, links both runs, and fixes the flake's root cause rather than retrying. From the filed issue on, the machine is as for FILE_ISSUE.
- **STOP**: nothing on `main`. With a red issue open, tf tends the fixer.
- Every refresh: labels `run-ci` on open PRs that close an open red issue.

Manual runs from the status menu dispatch without the status.
