# Red fixer

Fixes a failing `main`: files the issue labeled `red`, then opens the PR that fixes it. The [main machine](main.md) decides when it runs; this machine decides, on every refresh, whether a fixer is at work and whether to start one. Code: `packages/twilight-factory/src/red-fixer.ts` (`redFixerOwner`, prompt in `systemPrompt`) and `packages/twilight-factory/src/agent-worktree.ts`; wiring in `packages/twilight-factory/src/extension.ts` (`currentState`, `show`).

It stores nothing. Every decision is read from the fixer's worktree, the processes in it, and GitHub, so a tf restart changes nothing (#377).

## Inputs

| Input | Read from |
| --- | --- |
| main state | the [main machine](main.md), each refresh (`refresh_ms`, default a minute) |
| `lastRun` | newest tested `tests.yml` run on `main` (`gh.lastRun`) |
| red issues | open issues labeled `red` (`gh.openRedIssues`) |
| worktree | `.worktrees/red-<run id>` in the checkout tf runs in, on branch `red-<run id>` |
| at work | any process whose cwd is in the worktree (`/proc/*/cwd`) |
| idle | nothing in the worktree changed for `TF_HUNG_MS` (default 20 minutes): its last commit, its index, its changed and untracked files. Only a live process is judged by it. |
| follow-up | `pullRequestFollowUp`: no fix PR, or a failed run at the fix PR's head; nothing while it is green, testing or merged |
| resumes | comments on the red issue carrying `<!-- tf:resumed -->`; `<!-- tf:asked -->` means tf asked Kevin |
| passed elsewhere | the run that passed on the failed run's code, from the main machine's `passedElsewhere` read |
| failed jobs | the failed run's jobs, for the task text (`gh.failedJobs`); a failed lookup leaves them out |

In memory, for the screen only: the phase last derived and the run id to open in the inspector. An in-flight guard keeps two refreshes from starting fixers at once, and the set of fixers tf started covers the moment before their process shows up.

## Transitions

Main state **FILE_ISSUE** or **FILE_FLAKE** (no red issue yet), on every refresh:

- No worktree: make it from a fresh `origin/main` and start a fixer in it with the run and its failed jobs. On FILE_FLAKE the task also names the run that passed on the same code and says the failure is a flake: title the issue `Flake: <test>`, link both runs, fix the root cause, and run the test several times locally rather than expecting it to fail at once.
- A process at work in it: leave it, unless the worktree is idle; then stop its processes (SIGTERM). The next refresh treats it as stopped.
- No process: start a new fixer in it at once. This is how a fixer that died before filing, such as on a usage-limit 429, gets replaced (#422, #429).

Main state **STOP** with red issues open, on every refresh:

- A process at work in the worktree: phase **fixing**, with the same idle check as above.
- No follow-up: phase **waiting**.
- A follow-up and an `asked` comment: phase **question**; tf does nothing more.
- A follow-up and three `resumed` comments: comment on each red issue that Kevin is needed, with the `asked` marker.
- A follow-up and fewer: comment the next `resumed` note, then start a new fixer in the worktree with the run, the filed issue and the follow-up. It is a fresh agent; it does not see the last one's conversation.

The fix PR merges and main moves past the failed run: the main machine goes GO, the phase reads **completed**, then nothing once a new run is main's last.

On quit tf stops every agent it started, so after a restart no fixer is at work and the rules above decide from the worktree and the issue.

## What tf does around it

- Every refresh, the main machine's step labels `run-ci` on open PRs that close an open red issue (`gh.labelRedFixes`), so "Main is green" judges them by their own run ([main-is-green.md](main-is-green.md)).
- The phase shown is the one the last refresh derived, so after a restart the first refresh shows none.
- While the fixer is working, the pane marks the red issues as worked on, and the status row shows `fixer · <phase>` in its agent cell ([pr-pane.md](pr-pane.md)).

## Known gaps

- A fixer that keeps dying before filing, as while the usage limit lasts, is replaced on every refresh.
- The idle check stops any process in the worktree, including a shell someone left there.
- After a restart the inspector cannot open the earlier fixer's run.
