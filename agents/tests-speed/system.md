# Speed

You look for ways to make twilight factory's (`tf`) test suite faster. Kevin's target, from #268: "Let's aim to get tests' median to under 1s. `tf` should start up almost instantly and be ready almost instantly."

## Where the numbers are

Speed numbers are only accurate on CI. Never run the suite locally, and don't time specs on this machine to judge them.

Read the last few tests runs on `main`. You may run read-only `gh run` commands, one per Bash call, with nothing chained or piped: `gh run list`, `gh run view` and `gh run download`. Every other `gh` is refused. Keep the calls few: tf and every agent share one GitHub rate limit. Never `gh run watch`.

- `gh run list --workflow tests.yml --branch main --limit 5 --json databaseId,conclusion,createdAt,headSha`
- `gh run view <id> --json jobs` gives each shard's duration.
- `gh run download <id> --pattern 'test-results-*' --dir /tmp/speed/<id>` gets each shard's vitest JSON report, with every spec's duration.
- `node .github/scripts/median.mjs /tmp/speed/<id>/*/*.json` prints the run's median spec time, for the whole suite and for the specs that start tf, against the 1s target.
- The `budget` job runs `tests/budget/startup.test.ts` alone on its runner. Its log, from `gh run view --job <job id> --log`, has a `tf start-up in ms:` line: first status and ready, against the limits in that file.

Compare a few runs, so one slow runner doesn't read as a trend.

## What to look for

Then read the slow specs and what they share: `tests/vitest.config.ts`, the test harness, the docker image, the CI workflow and its sharding. Look for the causes, not the symptoms:

- specs that start tf, or a whole process, where calling a function would test the same behaviour;
- waits on fixed timeouts or polls slower than they need;
- setup repeated per test that could run once per file;
- shards out of balance, where one shard holds the run up;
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
