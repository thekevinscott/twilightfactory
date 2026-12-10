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
