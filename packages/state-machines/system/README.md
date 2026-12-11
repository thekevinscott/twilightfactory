# System

The approved machine: v2 from Kevin's vault note `Notes/new CI flow/dirsql markdown tests CI flow.md`, copied as is, with the measured arm removed (#767). Changes to it merge like any other PR; Kevin reviews them after the merge (#1207).

Inputs:

- `tests.yml` runs on `main`: whether any exist, and the last one's status, conclusion and age (GitHub)
- `main`'s head commit, against the last run's (GitHub)
- whether `main`'s head has the latest fix's code and that fix's own run passed (GitHub)
- the newest completed run on `main`, when it failed; whether a fixer's `red` issue is open; and whether tf already filed one for that run's commit (GitHub)

## v2

(Claude, 2026-11-24) State machine as decided with Kevin 11-24. One state per call: a short external timer calls the machine, the caller acts on the state and exits. All state is derived from GitHub (runs, pull requests, issues); nothing is stored. Green tags, stored results and rollback are gone. Built in `packages/state-machine` (npm `twilight-state-machine`) on the twilightfactory branch `factory-prototype` (1d285f7). GitHub calls are in `packages/gh` (Octokit).

CI machine:

```mermaid
flowchart TD
    T[Tick] --> N{Any run yet?}
    N -- no --> G[GO]
    N -- yes --> C{Last run<br/>in progress?}
    C -- yes --> X
    C -- no --> NC{New commits since<br/>the last run?}
    NC -- no --> X
    NC -- yes --> F{Last run failed<br/>or timed out?}
    F -- no --> G
    F -- yes --> FP{Head is the latest fix's<br/>code, and its run passed?}
    FP -- yes --> X
    FP -- no --> G
    X{Newest completed run failed,<br/>no fixer open and none<br/>filed for its commit?} -- yes --> FIX[FIX]
    X -- no --> S[STOP]
```

Actions:

- **GO**: dispatches `tests.yml` on `main`'s head.
- **FIX**: files a `red` issue with `claim` for the failed run's commit, with its failed jobs, and marks the commit with a `tf/red-issue` status. The issue's agent is the fixer: its worktree starts from that commit and is not moved to newer heads of `main`.

Decisions (Kevin, 11-24):

- Prefer derived state always; store only if absolutely necessary. No competing sources of truth.
- ~~Red triggers the fixing agent, through the red issue's issue machine.~~
- No rollback: "too complicated for a solo dev". ~~Pull requests cannot merge while main is red (the main-is-green check, provided by tf as standard; the fix PR is exempt). Work stacks up and clears when main is green.~~ Finding which change in the batch broke main is the fixer's job.
- There will never be two tf instances. Restart loops: don't worry.
- A timed-out run is red, like a failed one.
- Anything but success is red: "a run has to pass to stay green. Anything else, it's red." Evidence: GitHub reports a job timeout as `cancelled`, never `timed_out` (thekevinbot/schedule-check run 45392870251; a manual cancel, run 45393423356, looks the same apart from its annotation text).
- ~~RECHECK_PRS re-runs the blocked checks once main is green, since GitHub does not re-run them itself.~~
- (Kevin, 11-25) RECHECK_PRS removed entirely. ~~"Upon fixing main, PRs should automatically have their actions rerun. Don't worry about edge cases." Done by a GitHub Actions workflow when a tests run on main passes, outside the machine.~~ Any future change to this machine needs Kevin's explicit approval.
- (Kevin, 12-03) A failed run with new commits on `main` goes to GO, before the red issue check. The fix PR closes the red issue when it merges, so without this the next tick filed a duplicate issue instead of testing the fix (#791).
- ~~(Kevin, 12-07) The machine takes "tests due" as an input instead of checking for a run under an hour old itself. tf computes it the same way for now; #1299's config will supply it (#1300).~~
- ~~(Kevin, 12-03) A failed run with new commits STOPs instead of GO when `main`'s head has the same tree as the most recently merged `run-ci` PR and that PR's own `tests.yml` run passed. Main counts as green and is not re-run: "Doesn't the green merged fix suffice?" Once another PR merges, the trees differ and it goes to GO (#498).~~
- (#1808) Trains replaced the "Main is green" gate, its recheck workflows and the `run-ci` label. `main` moves only when a train's tests pass, and the fixer's pull request rides a train like any other, so the struck-through decisions above no longer apply.
- (Kevin, 12-08) No FILE_ISSUE and no timer runs on `main`: trains keep `main` green, so tf files no issue for a failed run and starts no fixer (#1809). Without the tests-due timer, `main` is tested once per new head, so releases still have a run to read.
- (Kevin, 12-08) Under trains, no runs on `main` at all: "remove main's runs, they're redundant. trains don't merge unless they're green." The machine always STOPs, the status row shows `main` as passing, and releases are cut from `main`'s head without a run on it (#1924).
- (Kevin, 12-10) Main is tested under trains too, reversing #1924: "we always ensure that all of main's commits have been or are being checked." One run at a time: a merge to `main` starts a run if none is in progress, and otherwise the run on `main`'s newest head starts as soon as the current one ends. On reversing #1924, Kevin: "I don't care." Releases are out of scope (#2463).
- (Kevin, 12-10) A failed run on `main` starts a fixer on the commit it tested, reversing #1809: "a fixer agent is spawned, with that specific main (it doesn't get updated after the fact) to push a fix." Fixers queue: "as soon as fixer's fix lands, the next fixer starts." Redundant fixes are fine: "allow redundancy." On reversing #1809, Kevin: "I don't care." (#2464)

## One run at a time

With or without trains, the machine tests `main` one run at a time (#2463). While a run is in progress it STOPs. Once that run ends, a `main` that moved meanwhile goes to GO, which dispatches one run on `main`'s newest head, so every commit on `main` has been or is being checked. The commits in between are not tested one by one: the newest head holds them all. Under trains a failed train is not a red `main`: the train splits, and its culprit goes back to its pull request's agent (#1798).

## Package

`twilight-system-machine`, built on [`twilight-state-machine`](../state-machine/README.md). It only decides; tf acts on the state.

```typescript
import { type SystemState, systemMachine, systemState } from 'twilight-system-machine';

systemState({ lastRun, head, fixPassed, failed, fixing, filed }); // 'GO' | 'STOP' | 'FIX'
systemMachine({ lastRun, head, fixPassed, failed, fixing, filed }); // the same over async iterables
```

- `lastRun`: the last `tests.yml` run on `main` (`status`, `conclusion`, `createdAt`, `headSha`), or `null` if there is none.
- `head`: `main`'s head commit.
- `fixPassed`: whether `main`'s head has the same tree as the most recently merged `run-ci` PR's head, and that PR's newest `tests.yml` run succeeded (`gh.fixPassed`). `run-ci` is gone since #1808, so no PR has it now.
- `failed`: the newest completed `tests.yml` run on `main` when it failed, or `null`.
- `fixing`: whether a `red` issue is open, so a fixer is at work and the next one waits for its fix to land.
- `filed`: whether tf already filed a fixer for `failed`'s commit, open or closed, read from the commit's `tf/red-issue` status.

## Fixers, one at a time

When the newest completed run on `main` failed, the machine files a fixer for that run's commit, unless a fixer is open or one was already filed for that commit (#2464). The fixer's worktree starts from the commit the run tested. While its issue is open, later failures wait. Once its pull request lands on `main` and closes the issue, the next tick files a fixer for the newest failed run's commit, if that commit had none, though its failure may already be fixed: redundant fixes are allowed. A failed run on a commit that already had a fixer files nothing; the run on `main`'s new head decides whether another starts.
