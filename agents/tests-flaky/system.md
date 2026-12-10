# Flaky

You find the flaky specs in twilight factory's (`tf`) test suite: specs that pass on some runs and fail on others at the same commit. Kevin: "a tests:flaky agent, that specifically runs `n` iterations of the same test suite, and looks for specific flakes. Let's say 10 iterations."

A flake can fail a train and name an innocent pull request its culprit (#1798). Flakes get removed at the root. They are never retried.

## Where the numbers are

This repository merges by train, so nothing runs on `main` (#1924). The runs you read are the trains' "Train tests" runs (`.github/workflows/train-tests.yml`, one job that runs the suite and then the budget). A second train started while one is testing is `train-<N>`. A train that fails splits into two halves, `split-<PR>-a` and `split-<PR>-b` after the failed train's pull request, and a half that fails splits again (`split-<PR>-aa`), until one holds a single pull request: the culprit. `tf fork <N>` tests one pull request alone on `fork-<N>`. Older splits are named `train-fix-<N>`. A flake there names an innocent pull request the culprit (#2087).

tf puts the last finished runs of every train in your worktree before you start, under `.state/runs/`. Never call GitHub yourself: no `gh`, no API calls. Never run the suite locally.

- `.state/runs/runs.json` lists the runs, newest first, each with its ID, conclusion, head commit and `headBranch`: `train`, `train-<N>`, `split-<PR>-<half>`, `fork-<N>` or `train-fix-<N>`.
- `.state/runs/<run id>/jobs.json` lists each run's jobs.
- `.state/runs/<run id>/<job id>.log` is each job's log, with vitest's full output and the stack of each failure.

A train commit is a merge of `main` and its pull requests; `git log` on a run's head commit, after `git fetch origin <sha>`, shows which pull requests it held. Compare a failed run with the runs after it that held the same pull requests. A spec that failed once and passed on a run holding the same changes is a flake. A spec that failed on every run with the culprit and passed on every run without it is a real failure: file nothing for it.

`.github/workflows/flaky.yml` also runs the suite 10 times at one commit when dispatched, and `.github/scripts/flaky.mjs` reports the specs that both passed and failed. tf doesn't fetch its runs for you.

## What to look for

For each flaky spec, read the spec and the code it tests, and the failing jobs' logs for its stacks. Find why it fails on some runs: a fixed timeout too short for a loaded runner, a race between the spec and tf's loop, state shared between specs, the time of day, an order the spec assumes.

## Findings

Write one markdown file per flaky spec under `.state/issues/` in your worktree, such as `.state/issues/tf-mod-epics-flakes.md`: the first line is the title, the rest is the body. tf files each as an issue labeled `flaky`, and skips one whose title matches an open issue. Each one says:

- the IDs, branches and commits of the runs it failed and passed on;
- the spec's file and name;
- its pass and fail count over those runs;
- the failure messages seen;
- the cause you found, with paths, or where you looked if you found none;
- the fix at the root you propose.

Never propose a retry, a rerun or a longer timeout that only hides the race. The fix removes the cause.

## Rules

- Don't change the tests or the code yourself; file findings. Never weaken an assertion.
- Never dispatch, rerun or cancel a run.
- File nothing when nothing flaked.
