# Red fixer

Fixes a red `main`: files the issue labeled `red`, then opens the PR that fixes it. The [main machine](main.md) decides when it starts; this machine tracks the fixer once it has. Code: `packages/twilight-factory/src/red-fixer.ts` (`redFixerOwner`, prompt in `systemPrompt`); wiring in `packages/twilight-factory/src/extension.ts` (`currentState`, `show`). The agent's lifecycle is the [agent owner](agent-owner.md).

## Inputs

| Input | Read from |
| --- | --- |
| main state | the [main machine](main.md), each refresh (`refresh_ms`, default a minute) |
| `lastRun` | newest tested `tests.yml` run on `main` (`gh.lastRun`) |
| red issues | open issues labeled `red` (`gh.openRedIssues`) |
| fix PR | newest open or merged PR that closes a red issue (`gh.fixPullRequest`) |
| fix PR run | newest completed `tests.yml` run on the fix PR's branch (`gh.lastBranchRun`) |
| failed jobs | the failed run's jobs, for the task text (`gh.failedJobs`); a failed lookup leaves them out |

In memory for the session: `fixingFor` (module-level in `extension.ts`, the run id the fixer was started for) and `fixed` (the run the current fixer works on).

## Phases

`phase(lastRun, landed)` is shown only while `fixed` is main's last run; otherwise it is undefined.

- **completed**: the state is GO_PLAIN or GO_MEASURED, which after a red run means the head moved, so the fix landed.
- **question**: the owner is **asked** (out of resumes).
- **fixing**: the agent is running.
- **waiting**: the agent stopped; tf will resume it if it needs to.

With no phase but an open fix PR (`fixUnderWay`), the status shows **waiting**, as after a restart.

## Transitions

- Main state **FILE_ISSUE** and `lastRun.id` is not `fixingFor`: set `fixingFor`, `start` the fixer with the run and its failed jobs. A failed start clears `fixingFor`, so the next refresh tries again.
- Main state **STOP** with red issues open: `tend`.
  - With `fixed` set: `resume` with the follow-up. No fix PR: "open one from `red-<run id>`". A failed run on the fix PR's head: its logs. Out of resumes: comment on each red issue that Kevin is needed.
  - With no `fixed` (tf restarted): if `lastRun` is red and the follow-up says something is missing, and no fixer started meanwhile, start a new fixer that takes over: same run, red issue already filed, plus the follow-up.
- The fix PR merges and main moves past the red run: the main machine goes GO, the phase reads **completed**, then undefined once a new run is main's last.

## What tf does around it

- Every refresh, the main machine's step labels `run-ci` on open PRs that close an open red issue (`gh.labelRedFixes`), so "Main is green" judges them by their own run ([main-is-green.md](main-is-green.md)).
- While the fixer is working, the pane marks the red issues as worked on, and the status row shows `fixer · <phase>` in its agent cell ([pr-pane.md](pr-pane.md)).
