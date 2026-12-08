# tests-speed log

## 2026-12-07

Runs read: 47881833691, 47883181233, 47926579227 (only green one), 47981620523, 47982730265 (in progress).

- Median: all specs 115-134ms; specs that start tf 998-1000ms, right on the 1s target. 47981620523 reports 35ms over 1680 tests: a failing run, likely fast failures. Don't trust medians from failing runs.
- Start-up budget (47926579227 only): first status 1014ms (limit 2000), ready 1196ms (limit 2500), six launches within 999-1036ms. The budget spec fails before it logs on red runs, so there is one data point. Ratchet candidate (about 1500/1800) once two or three more green runs agree.
- Specs that start tf sit at about 1s because tf start-up is about 1s. Start-up work is the lever for the median; needs profiling, not CI log reading.
- Filed: shards split by count, not duration (shard 7 at 224s file time vs shard 2 at 118s).
- `issue-agent/dispatch.test.ts` is 72-85s for 9 serial tests. The cap test takes 22-26s (4 agent sessions, about 5s per restart). Cause of the 5s per restart not found yet; look in the Pi agent start path before filing. The `working` fixture's `sleep 5` costs about 5s in "a again ... starts nothing".
- Shard setup (checkout, buildx, cache restore) takes about 40-60s before vitest starts.
