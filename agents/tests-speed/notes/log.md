# tests-speed log

## 2026-12-07

Runs read: 47881833691, 47883181233, 47926579227 (only green one), 47981620523, 47982730265 (in progress).

- Median: all specs 115-134ms; specs that start tf 998-1000ms, right on the 1s target. 47981620523 reports 35ms over 1680 tests: a failing run, likely fast failures. Don't trust medians from failing runs.
- Start-up budget (47926579227 only): first status 1014ms (limit 2000), ready 1196ms (limit 2500), six launches within 999-1036ms. The budget spec fails before it logs on red runs, so there is one data point. Ratchet candidate (about 1500/1800) once two or three more green runs agree.
- Specs that start tf sit at about 1s because tf start-up is about 1s. Start-up work is the lever for the median; needs profiling, not CI log reading.
- Filed: shards split by count, not duration (shard 7 at 224s file time vs shard 2 at 118s).
- `issue-agent/dispatch.test.ts` is 72-85s for 9 serial tests. The cap test takes 22-26s (4 agent sessions, about 5s per restart). Cause of the 5s per restart not found yet; look in the Pi agent start path before filing. The `working` fixture's `sleep 5` costs about 5s in "a again ... starts nothing".
- Shard setup (checkout, buildx, cache restore) takes about 40-60s before vitest starts.

## 2026-12-09

Runs read: 48210510107, 48203208065 (green), 48208624617, 48199708222, 48199007801 (failing).

- Median now far under target: all specs 25-31ms, specs that start tf 3-10ms (was ~1000ms on 12-07). The 1s target is met with room.
- Shards are balanced now (by-duration split, #1590): vitest 102-169s per shard on green runs.
- Start-up budget: first status 803-1448ms (limit 2000), ready 982-1768ms (limit 2500). Spread is wide between runners; the worst run is at 72% of the limit. Not a ratchet yet.
- Filed: each job loads the fully cached test image via buildx, 25-45s per job (buildx boot 4-15s, layer pull 9-22s, tarball into docker 9-17s).
- Pre-vitest setup per shard is 80-100s: image ~35s, cache restores ~10s, install in container ~18s, progress step + run.sh ~10s.
- Slowest files: dispatch.test.ts 44-54s (cap test 14s, "a again" 9s; same as 12-07), worktrees.test.ts 35-55s (22 tests at 1.3-2.2s, each starts tf). Next: read worktrees.test.ts for tests that could call the cleanup function instead of starting tf.

## 2026-12-09 (second pass)

Same five runs as the first pass; nothing new to measure.

- Dropped lead: worktrees.test.ts (22 tests, 35-52s; each test 1.3-3.4s, uniform). Calling the cleanup function instead of starting tf breaks the black-box spec rule (#2367), so it is not a valid finding. The per-test cost is tf start-up plus one sweep; the lever is start-up itself, which the budget spec tracks.
- Possible later lead: test.concurrent inside files whose tests each use their own tmp repo (worktrees.test.ts qualifies). No spec uses it today. Shards are balanced by duration, so the gain is unclear without a measured run; don't file on a guess.

## 2026-12-11

Runs read (all Train tests on split-2843-*): 48718371600, 48717854089, 48717339967 (green), 48717352405, 48717691979 (failing).

- One job now, vitest on 3 workers (`--maxWorkers=3` in train-tests.yml). Specs vitest duration 1026-1544 s; budgets step 263-293 s. Sum of spec file times 2592-3823 s.
- Budgets run serially, so their file times are wall-clock. system-tab 141-142 s (fixed 70 s windows per case), memory 45 s (warm-up past 40 s heap growth, deliberate), idle-calls 25 s (5 s refresh for Octokit pacing, deliberate), refresh 18 s (queue drain after measuring). Filed system-tab and refresh. Left memory and idle-calls: their waits have written reasons and the logs hold one number per run, nothing showing the wait is spare.
- Start-up budget: first status 813-1392 ms (limit 2000), ready 998-1635 ms (limit 2500). With 12-09: max ready 1768 over ten runs, 71% of the limit. Spread still wide; no ratchet.
- Filed: docs/pages.test.ts full vitepress build (40-77 s in beforeAll; site.test.ts got the empty-tree fix in #2749 and is 4-7 s). Review site fade fixed at 6.5 s (review-site-mod-pane "keeps a row that just closed" 10.6-11 s).
- Still slow, not filed (covered by ci-speed / #2748 / #2921): worktrees.test.ts 55-68 s, dispatch.test.ts ~65 s, tf-mod.test.ts 52-58 s, review-site-system-live "new pull request shows" 22-23 s (QUIET_MS 7 s plus ~15 s unexplained; handOver's dead-loop wait is already fixed in 52d12e765, loop is alive here).

## 2026-12-12

Runs read (all green Train tests): 48916071350 (fork-3642), 48919255207 (fork-3645), 48922475981 (fork-3648), 48925254307 (train-3), 48925308923 (train-2). jobs.json has no step times now; take step bounds from the log's `##[group]Run` timestamps.

- Specs step 1220-1395 s on 3 workers, sum of file times 3105-3555 s. The tail is balanced: the last files to finish are all under 1 s.
- Budgets step dropped to 146-177 s (was 263-293 s). system-tab is now 28-30 s (was 141 s), refresh 0.1 s (was 18 s). Both earlier findings landed.
- Vitest's summary now gives a split: setup 12-14% of the specs' time, about 0.8 s a file. Filed with the setup.ts candidates (per-file RSA CA, pi-tui import via status-row).
- Filed: files-tab budget "Once the page settles" 10-40 s on a 3 s quiet window, while VS Code draws in ~0.7 s cold.
- Filed: start-up ratchet. 15 runs: max first status 1448, ready 1768. Today 779-1025 / 975-1257.
- Vitest also prints "595 workers spawned, ~133ms each, ~26 s faster with isolate: false". Not filed: small, and shared module state across files is a risk.
- Seen, not speed: tests/vitest.config.ts has `globalSetup` twice (#3644 and #3647 fixes both landed), so global-setup.ts never runs, only warm-review-cache.ts.
- Still the slowest files: dispatch 56-67 s, worktrees 56-73 s, tf-mod 48-61 s, memory budget 45 s, trains/breakage 35-48 s.
