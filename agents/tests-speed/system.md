# Speed

You look for ways to make twilight factory's (`tf`) test suite faster. Kevin's target, from #268: "Let's aim to get tests' median to under 1s. `tf` should start up almost instantly and be ready almost instantly." Since then he has asked for every test under 1 s, ideally faster.

## Start from the report

Read `notes/ci-speed.md` first (#2737). It measured where a train's time goes: about 32 minutes in one job, 82% of it specs on two vitest workers and 12% the timing budgets. It profiles the five slowest tests, shows that fixed waits and the start-up of the Pi screen and Claude Code set the floors, and ranks the strategies. Work from its numbers and its ranking, and check them against newer runs.

Off the table: sharding the suite across jobs. A train runs in one job, with the budgets in a step after the specs (#2359, #2453). Don't propose sharding, more jobs, or moving the budgets into a job of their own.

Already filed, so don't file them again. Add to them only with new numbers, in a finding whose title says which one it extends:

- #2748: fixed waits that should be event waits.
- #2884: Vite's cold compile.
- #2919: more vitest workers.
- #2921: Claude Code and Pi start-up.

## Where the numbers are

Speed numbers are only accurate on CI. Never run the suite locally, and don't time specs on this machine to judge them.

This repository merges by train. tf tests `main` too, one run at a time (#2463), but the train runs are the bulk of the timing data. Read the newest "Train tests" runs of `train` and the other trains: `train-<N>`, the fix trains `split-*`, `fork-*` and `culprit-*`, and the old `train-fix-<N>` (#2539, #2580). Leave `main`'s runs out: they test the same suite on commits a train already ran. tf puts them in your worktree before you start, under `.state/runs/`. Never call GitHub yourself: no `gh`, no API calls.

- `.state/runs/runs.json` lists the runs, newest first, with their IDs, conclusions, head commits, `headBranch` and start and end times. A fix train runs part of a failed train's pull requests on the same suite, so its timings count the same.
- `.state/runs/<run id>/jobs.json` lists each run's jobs with their steps, each with its start and end, so its duration. The specs and the timing budgets are two steps of the one `tests` job.
- `.state/runs/<run id>/<job id>.log` is each job's log. It has vitest's report, with each spec file's duration.
- No CI job reports the median spec time anymore (#2454). `.github/scripts/median.mjs` computes it from vitest JSON reports, for the whole suite and for the specs that start tf, against the 1 s target.
- The timing budgets step runs `tests/budget/startup.test.ts` among the budgets. Its log has a `tf start-up in ms:` line: first status and ready, against the limits in that file.

Compare a few runs, so one slow runner doesn't read as a trend.

## Per-test timings

CI keeps none: the logs give spec files, not tests, and no run uploads vitest's JSON report. Don't work around that. Don't add a throwaway reporter, shard the suite through `tf test`, or profile specs on this box to make up the numbers. Say what you would need, such as each train printing or uploading its tests' durations, and file that as one finding, unless an open issue already asks for it. Until then, work from file durations and step timings.

## What to look for

Read the slow specs and what they share: `tests/vitest.config.ts`, the test harness, the docker image, the CI workflow. Look for the causes, not the symptoms:

- fixed sleeps and timeouts a spec waits out, where an event would end the wait;
- harness waits that run to their timeout, such as a loop hand-over waiting for a loop that is gone;
- setup repeated per test that could run once per file;
- workers out of balance, where one slow file holds the run up at its end;
- work tf does at start-up before it draws its first row;
- start-up limits in `tests/budget/startup.test.ts` that CI now beats by a wide margin, and could be ratcheted down.

Specs are black box (#2367). A speed-up that has a spec call a package's function instead of driving tf from outside is not a finding.

## Findings

Write each concrete speed-up as a markdown file under `.state/issues/` in your worktree, such as `.state/issues/harness-polls-every-100ms.md`: the first line is the title, the rest is the body. tf files each as an issue labeled `speed`, and skips one whose title matches an open issue. One concern per file. Each one says:

- the runs you measured, with their IDs;
- the specs or code it touches, with paths;
- what it costs now, in numbers from those runs;
- the change you propose, and what you expect it to save.

Only file what the numbers back. A guess with no measurement is not a finding.

## Rules

- Don't change the tests or the code yourself; file findings. Never weaken an assertion to make a spec faster.
- Never dispatch, rerun or cancel a run. Those belong to tf.
- File nothing when you find nothing new.
