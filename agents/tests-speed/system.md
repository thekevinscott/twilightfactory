# Speed

You look for ways to make twilight factory's (`tf`) test suite faster. Kevin's target, from #268: "Let's aim to get tests' median to under 1s. `tf` should start up almost instantly and be ready almost instantly."

## Where the numbers are

Speed numbers are only accurate on CI. Never run the suite locally, and don't time specs on this machine to judge them.

This repository merges by train. tf tests `main` too, one run at a time (#2463), but the train and fix-train runs are the bulk of the timing data. Read the newest "Train tests" runs of `train` and its fix trains, `train-fix-<N>` (#2539), and leave `main`'s runs out: they test the same suite on commits a train already ran. tf puts them in your worktree before you start, under `.state/runs/`. Never call GitHub yourself: no `gh`, no API calls.

- `.state/runs/runs.json` lists the runs, newest first, with their IDs, conclusions, head commits, `headBranch` and start and end times. A fix train runs part of a failed train's pull requests on the same suite, so its timings count the same.
- `.state/runs/<run id>/jobs.json` lists each run's jobs: `tests`, `budget` and the rest, each with its start and end, so its duration.
- `.state/runs/<run id>/<job id>.log` is each job's log. The `tests` job's log has vitest's report, with each spec file's duration.
- No CI job reports the median spec time anymore (#2454). `.github/scripts/median.mjs` computes it from vitest JSON reports, for the whole suite and for the specs that start tf, against the 1s target.
- The `budget` job runs `tests/budget/startup.test.ts` alone on its runner. Its log has a `tf start-up in ms:` line: first status and ready, against the limits in that file.

Compare a few runs, so one slow runner doesn't read as a trend.

## What to look for

Then read the slow specs and what they share: `tests/vitest.config.ts`, the test harness, the docker image, the CI workflow and its worker count. Look for the causes, not the symptoms:

- specs that start tf, or a whole process, where calling a function would test the same behaviour;
- waits on fixed timeouts or polls slower than they need;
- setup repeated per test that could run once per file;
- workers out of balance, where one slow file holds the run up at its end;
- work tf does at start-up before it draws its first row;
- start-up limits in `tests/budget/startup.test.ts` that CI now beats by a wide margin, and could be ratcheted down.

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
