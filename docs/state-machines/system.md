# System

The approved machine: v2 from Kevin's vault note `Notes/new CI flow/dirsql markdown tests CI flow.md`, copied as is, with the measured arm removed (#767). Any other machine, or any change to these, needs his approval.

Inputs:
- `tests.yml` runs on `main`: whether any exist, and the last one's status, conclusion and age (GitHub)
- `main`'s head commit, against the last run's (GitHub)
- open issues labeled `red` (GitHub)
- whether the fixing agent is running (OS)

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
    F -- yes --> I{Red issue<br/>open?}
    I -- yes --> S
    I -- no --> FI[FILE_ISSUE]
    F -- no --> H{Last run under<br/>an hour old?}
    H -- yes --> S
    H -- no --> NC{New commits since<br/>the last run?}
    NC -- no --> S
    NC -- yes --> G
```

Local tf machine (one tf per repo):

```mermaid
flowchart TD
    T[tf start or tick] --> I{Red issue<br/>open?}
    I -- no --> ID[Idle]
    I -- yes --> R{Fixing agent<br/>running?}
    R -- yes --> W[Wait]
    R -- no --> SA[Start the fixing agent]
    SA --> FX[Agent fixes forward, confirms green,<br/>closes the issue]
```

Decisions (Kevin, 11-24):
- Prefer derived state always; store only if absolutely necessary. No competing sources of truth.
- Red triggers the fixing agent. The agent runs locally under tf; "running" is tf's own child process.
- No rollback: "too complicated for a solo dev". Pull requests cannot merge while main is red (the main-is-green check, provided by tf as standard; the fix PR is exempt). Work stacks up and clears when main is green. Finding which change in the batch broke main is the fixer's job.
- There will never be two tf instances. Restart loops: don't worry.
- A timed-out run is red, like a failed one.
- Anything but success is red: "a run has to pass to stay green. Anything else, it's red." Evidence: GitHub reports a job timeout as `cancelled`, never `timed_out` (thekevinbot/schedule-check run 45392870251; a manual cancel, run 45393423356, looks the same apart from its annotation text).
- ~~RECHECK_PRS re-runs the blocked checks once main is green, since GitHub does not re-run them itself.~~
- (Kevin, 11-25) RECHECK_PRS removed entirely. "Upon fixing main, PRs should automatically have their actions rerun. Don't worry about edge cases." Done by a GitHub Actions workflow when a tests run on main passes, outside the machine. Any future change to this machine needs Kevin's explicit approval.

Open: telling a test failure from an infra failure (Claude's suggestion: separate workflow jobs, read the test job's conclusion).

The issue machine is in [issue.md](issue.md).
