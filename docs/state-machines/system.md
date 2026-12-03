# System

The approved machine: v2 from Kevin's vault note `Notes/new CI flow/dirsql markdown tests CI flow.md`, copied as is, plus the changes he approved since. Any other machine, or any change to these, needs his approval.

## v2

(Claude, 2026-11-24) State machine as decided with Kevin 11-24. One state per call: a short external timer calls the machine, the caller acts on the state and exits. All state is derived from GitHub (runs, pull requests, issues); nothing is stored. Green tags, stored results and rollback are gone. Built in `packages/state-machine` (npm `twilight-state-machine`) on the twilightfactory branch `factory-prototype` (1d285f7), except the local tf machine. GitHub calls are in `packages/gh` (Octokit).

CI machine:

```mermaid
flowchart TD
    T[Tick] --> N{Any run yet?}
    N -- no --> G[GO]
    N -- yes --> C{Last run<br/>in progress?}
    C -- yes --> S[STOP]
    C -- no --> F{Last run failed<br/>or timed out?}
    F -- yes --> RC{New commits since<br/>the last run?}
    RC -- yes --> G
    RC -- no --> I{Red issue<br/>open?}
    I -- yes --> S
    I -- no --> FI[FILE_ISSUE]
    F -- no --> H{Last run under<br/>an hour old?}
    H -- yes --> S
    H -- no --> NC{New commits since<br/>the last run?}
    NC -- no --> S
    NC -- yes --> G
```

(#764) One kind of run: GO replaces GO_MEASURED and GO_PLAIN, and the two measured checks are gone. New commits after a red run mean the fix merged, so the machine runs again to confirm it (#185).

Local tf machine (one tf per repo):

```mermaid
flowchart TD
    T[tf start or tick] --> I{Red issue<br/>open?}
    I -- no --> ID[Idle]
    I -- yes --> R{Fixing agent<br/>running?}
    R -- yes --> W[Wait]
    R -- no --> SA[Start the fixing agent]
    SA --> FX[Agent fixes forward, confirms green<br/>with a run of the kind that went red,<br/>closes the issue]
```

Decisions (Kevin, 11-24):
- Prefer derived state always; store only if absolutely necessary. No competing sources of truth.
- ~~A measured run compares against the baseline inside the run, so results are not stored.~~
- ~~Red from either run kind triggers the fixing agent.~~ (#764) A red run triggers the fixing agent. The agent runs locally under tf; "running" is tf's own child process.
- No rollback: "too complicated for a solo dev". Pull requests cannot merge while main is red (the main-is-green check, provided by tf as standard; the fix PR is exempt). Work stacks up and clears when main is green. Finding which change in the batch broke main is the fixer's job.
- There will never be two tf instances. Restart loops: don't worry.
- A timed-out run is red, like a failed one.
- Anything but success is red: "a run has to pass to stay green. Anything else, it's red." Evidence: GitHub reports a job timeout as `cancelled`, never `timed_out` (thekevinbot/schedule-check run 45392870251; a manual cancel, run 45393423356, looks the same apart from its annotation text).
- The fixer confirms with the kind of run that went red (`confirmFix`), so a speed or memory failure is re-measured. ~~Second layer: the machine re-measures when the last measured run did not pass (failed, timed out or cancelled), in case a fix was confirmed by a plain run.~~ (#764) Removed with the measured runs.
- ~~RECHECK_PRS re-runs the blocked checks once main is green, since GitHub does not re-run them itself.~~
- (Kevin, 11-25) RECHECK_PRS removed entirely. "Upon fixing main, PRs should automatically have their actions rerun. Don't worry about edge cases." Done by a GitHub Actions workflow when a tests run on main passes, outside the machine. Any future change to this machine needs Kevin's explicit approval.

Open: telling a test failure from an infra failure (Claude's suggestion: separate workflow jobs, read the test job's conclusion).


## Approved changes

- (Kevin, 12-02, #537) An issue's agent has stopped and an open draft PR whose body starts with `Needs Kevin's approval` closes or mentions the issue (`Fixes #N` or `Refs #N`): the issue waits on Kevin. tf starts no new agent and posts no comment. Once he marks the draft ready, the usual follow-up applies.
- (Kevin, 12-03, #752) A stopped agent whose issue is labeled `icebox` gets no new agent and no comment. An agent already at work is left alone.
- (Kevin, 12-03, #764) No measured vs plain runs: "Let's abandon the concept of measured versus plain, and simplify. We don't measure here." GO_MEASURED and GO_PLAIN become GO; "last measured run did not pass" and "measured run in the last day" are gone.
