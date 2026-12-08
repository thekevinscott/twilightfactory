# System

The approved machine: v2 from Kevin's vault note `Notes/new CI flow/dirsql markdown tests CI flow.md`, copied as is, with the measured arm removed (#767). Changes to it merge like any other PR; Kevin reviews them after the merge (#1207).

Inputs:
- `tests.yml` runs on `main`: whether any exist, and the last one's status, conclusion and age (GitHub)
- `main`'s head commit, against the last run's (GitHub)
- open issues labeled `red` (GitHub)
- whether `main`'s head has the latest fix's code and that fix's own run passed (GitHub)
- whether tests are due (tf: the `tests_due` command in `.twilightfactory.toml`, by default the last run is over an hour old, #1301)
- `merge` in `.twilightfactory.toml`, and with `merge = "train"` the open train: its branch, head and last `tests.yml` run (#1728)

## Trains

With `merge = "train"` (#1726), main only ever holds green trains, so it needs no runs of its own. The machine tests the open train instead: it runs the same chart below with the train's last run and head in place of main's, and GO dispatches `tests.yml` on the train's branch. With no open train, or one with nothing beyond main, it STOPs. Without the setting, nothing changes: the machine tests `main`.

## v2

(Claude, 2026-11-24) State machine as decided with Kevin 11-24. One state per call: a short external timer calls the machine, the caller acts on the state and exits. All state is derived from GitHub (runs, pull requests, issues); nothing is stored. Green tags, stored results and rollback are gone. Built in `packages/state-machine` (npm `twilight-state-machine`) on the twilightfactory branch `factory-prototype` (1d285f7). GitHub calls are in `packages/gh` (Octokit).

CI machine:

```mermaid
flowchart TD
    T[Tick] --> N{Any run yet?}
    N -- no --> G[GO]
    N -- yes --> C{Last run<br/>in progress?}
    C -- yes --> S[STOP]
    C -- no --> F{Last run failed<br/>or timed out?}
    F -- yes --> FC{New commits since<br/>the last run?}
    FC -- yes --> FP{Head is the latest fix's<br/>code, and its run passed?}
    FP -- yes --> S
    FP -- no --> G
    FC -- no --> I{Red issue<br/>open?}
    I -- yes --> S
    I -- no --> FI[FILE_ISSUE]
    F -- no --> H{Tests due?}
    H -- no --> S
    H -- yes --> NC{New commits since<br/>the last run?}
    NC -- no --> S
    NC -- yes --> G
```

Actions:
- **FILE_ISSUE**: files an issue labeled `red` and `claim` for the failed run. Its body names the failed job, its conclusion and its annotations (timeout, cancel, runner lost), so the agent knows a test failure from an infra failure. For a job whose tests ran, it also lists the first ten failing tests from the job's log, each with its assertion message and line, since the agent can't read GitHub. The [issue machine](../issue/README.md) starts the agent that fixes it; its PR closes the issue when it merges.

Decisions (Kevin, 11-24):
- Prefer derived state always; store only if absolutely necessary. No competing sources of truth.
- Red triggers the fixing agent, through the red issue's issue machine.
- No rollback: "too complicated for a solo dev". Pull requests cannot merge while main is red (the main-is-green check, provided by tf as standard; the fix PR is exempt). Work stacks up and clears when main is green. Finding which change in the batch broke main is the fixer's job.
- There will never be two tf instances. Restart loops: don't worry.
- A timed-out run is red, like a failed one.
- Anything but success is red: "a run has to pass to stay green. Anything else, it's red." Evidence: GitHub reports a job timeout as `cancelled`, never `timed_out` (thekevinbot/schedule-check run 45392870251; a manual cancel, run 45393423356, looks the same apart from its annotation text).
- ~~RECHECK_PRS re-runs the blocked checks once main is green, since GitHub does not re-run them itself.~~
- (Kevin, 11-25) RECHECK_PRS removed entirely. "Upon fixing main, PRs should automatically have their actions rerun. Don't worry about edge cases." Done by a GitHub Actions workflow when a tests run on main passes, outside the machine. Any future change to this machine needs Kevin's explicit approval.
- (Kevin, 12-03) A failed run with new commits on `main` goes to GO, before the red issue check. The fix PR closes the red issue when it merges, so without this the next tick filed a duplicate issue instead of testing the fix (#791).
- (Kevin, 12-07) The machine takes "tests due" as an input instead of checking for a run under an hour old itself. tf computes it the same way for now; #1299's config will supply it (#1300).
- (Kevin, #1728) With `merge = "train"`, tests run on the open train's head when it has commits not yet tested, on the same `tests_due` schedule; main itself no longer needs runs.
- (Kevin, 12-03) A failed run with new commits STOPs instead of GO when `main`'s head has the same tree as the most recently merged `run-ci` PR and that PR's own `tests.yml` run passed. Main counts as green and is not re-run: "Doesn't the green merged fix suffice?" Once another PR merges, the trees differ and it goes to GO (#498).

## Package

`twilight-system-machine`, built on [`twilight-state-machine`](../state-machine/README.md). It only decides; tf acts on the state.

```typescript
import { type SystemState, systemDecision, systemMachine, systemState } from 'twilight-system-machine';

systemState({ lastRun, head, redIssueOpen, fixPassed, testsDue }); // 'GO' | 'STOP' | 'FILE_ISSUE'
systemDecision({ lastRun, head, redIssueOpen, fixPassed, testsDue, merge, train }); // { state, ref }: ref is the branch GO tests
systemMachine({ lastRun, head, redIssueOpen, fixPassed, testsDue }); // the same over async iterables
```

- `lastRun`: the last `tests.yml` run on `main` (`status`, `conclusion`, `createdAt`, `headSha`), or `null` if there is none.
- `head`: `main`'s head commit.
- `redIssueOpen`: whether an issue labeled `red` is open.
- `fixPassed`: whether `main`'s head has the same tree as the most recently merged `run-ci` PR's head, and that PR's newest `tests.yml` run succeeded (`gh.fixPassed`).
- `testsDue`: whether a green run is old enough to test `main` again. tf sets it from the `tests_due` command in `.twilightfactory.toml`, which by default says so once the last run is over an hour old (#1301).
- `merge`: `"main"` (the default) or `"train"`.
- `train`: the open train (`branch`, `head`, `lastRun`), or `null` when none is open. Read only with `merge = "train"`.
