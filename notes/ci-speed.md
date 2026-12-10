# Where a train's test run spends its time (#2737)

Measured 2026-12-10. Kevin's target: every test under 1 second, ideally faster.

## Sources

- Job and step timings come from the public Actions API (no token). That covers 45 recent `train-tests.yml` jobs (25 passed, 20 failed, 2026-12-10 04:00 to 20:10 UTC) and 6 train runs from before #2359 folded the train into one job.
- Per-test timings: CI keeps none. Train logs need admin rights, and `test-results/tests.json` is never uploaded. So the full suite ran on Actions through `tf test`, in six `--shard`s on the same runner type, image and two workers as a train, with a throwaway reporter that printed the slowest tests as a public notice. GitHub cuts a notice near 4 KB, so each shard shows only its ~27 slowest tests.
- Profiles: the five slowest tests, run locally one at a time (Kevin OK'd those five). Each ran with `git` and `node` wrapped in a logging shim, plus timestamps at the test's own steps. Local runs are faster than CI: one test alone on a 32-core box against two workers on 4 vCPU. The docs build took 13 s here and 31 s on CI.

## Where a train's 32 minutes go

One job on `ubuntu-latest` (4 vCPU, 16 GB). Minutes, over 45 jobs:

| Step                                                              | median | p90  |
| ----------------------------------------------------------------- | ------ | ---- |
| Set up job, checkout, setup-node                                  | 0.1    | 0.1  |
| `setup-tests` (image from cache, pnpm install, curtaincall build) | 0.8    | 0.9  |
| Specs (`just build`, then vitest, 2 workers)                      | 26.1   | 29.8 |
| Timing budgets                                                    | 3.7    | 4.9  |
| Post steps                                                        | 0.0    | 0.0  |
| Whole job                                                         | 31.7   | 34.5 |

A train waits a median 2 s for a runner, p90 55 s.

Setup and teardown take under a minute together. More caching of the pnpm store, Docker layers, `dist/` or Playwright browsers can save at most that minute. The image already loads from the Actions cache and the browsers ship inside it. Specs take 82% of the job and budgets 12%.

## Where the spec time goes

Across the six shards: 2,138 tests (vitest counts each `test.each` row), 2,746 s of test time, or 46 worker-minutes. With two workers that matches the 26-minute step.

- 717 tests (34%) take over 1 s. They hold 2,628 s, which is 96% of all test time.
- The 165 tests in the shards' notices, each over about 5 s, take 1,253 s: 8% of tests, 46% of the time.
- The five slowest take 111 s together, 4% of the time. Fixing only them saves about one minute per train. The target matters because of the long tail.

### The five slowest tests

CI time is from the sharded run. The breakdown is from the local profile.

**1. `docs/site.test.ts` > The docs site builds its index and how-it-works pages. CI 31.0 s, local 13.1 s.**

- VitePress start: 0.7 s.
- Client and server bundles: 2.5 s.
- Rendering 594 pages: 9.5 s, at 1.6 GB peak RSS. The spec checks two of them.
- Git and tf: none.

Fix: build only the pages the spec checks, with a page filter the docs config reads from an env var. That brings it to about 3.5 s. A real VitePress build cannot get under 1 s, because the bundles alone take 2.5 s. Getting under 1 s means taking the build out of the train and relying on `docs.yml`'s own build, which already runs before each deploy. A broken docs build would then land on main and fail only at deploy. That trade is Kevin's call.

**2. `review/review-site-chat-loop-restart.test.ts` > The review chat resumes after tf loop restarts. CI 22.8 s, local 22.2 s.**

- Chromium launch: 0.3 s, in `beforeAll`.
- Repo, fixture, loop and chat session: 0.6 s.
- `tf review-server` prints its URL: 0.26 s.
- Page load and first turn shown: 0.27 s.
- `sleep(DOWN_MS)`: 5.0 s, to outlast the browser's 3 s EventSource retry.
- `githubChanged()`: 15.5 s. The harness's `handOver` (`tests/loop-swap.ts`) waits up to 15 s for two loops to listen on the shared port. This spec killed the old loop, so only one ever listens, and the wait runs to its timeout. It waits through `spawnSync`, which also blocks the worker's event loop, Playwright included.
- New turn shows: 0.8 s.
- Git: 49 calls, 0.05 s.

Fix: have `handOver` wait for a second listener only while the old loop is still alive. That cuts 15.5 s for this spec and for any other spec that restarts a dead loop. Next, let the review site's stream send a `retry:` that a test env var can shorten, as `TF_REFRESH_MS` does for ticks, and drop `DOWN_MS` to about 200 ms. Expected total: about 1.3 s. The last step to under 1 s is to share one Chromium across the folder's files.

**3. `train/train-tick-late.test.ts` > A train tick whose ruleset read answers after its bound pushes nothing. CI 20.7 s, local 20.1 s.**

- Vitest start, repo and fixture: 1.1 s. The git fixture itself takes 0.05 s.
- `tf run` start to its first git call: 0.2 s.
- The tick bound, `TF_TRAIN_TICK_MS=6000`: 6.0 s before "did not finish".
- The newer tick pushes `train`: 2.4 s later. Its git work takes about 10 ms. The rest is waiting, which I did not pin down. The refresh is 200 ms and the stall setting is 1 s.
- `sleep(1500)` and then `sleep(10_000)`: 11.5 s, to prove the late tick pushes nothing.
- Git: 425 calls, 0.51 s in all.

Fix: shrink the bound to about 300 ms, and the fixture's 14 s ruleset delay to just past it. Swap both sleeps for an event: have tf print a line when a late tick's read returns and it drops its work, or wait for the proxy to have answered the late request, then one more tick. Expected total: about 1 s, if the 2.4 s gap is a setting the spec can shorten.

**4. `issue-agent/dispatch.test.ts` > After three new agents without a green PR, tf comments on the issue and starts no more. CI 18.4 s, local 14.1 s.**

- `tf pi` (the old Pi screen) up and status shown: 1.8 s.
- Row selected: 0.05 s.
- Four agent runs against the fixture model, about 0.6 s each. Idle gaps between them of 1.2 s, 2.4 s and 2.4 s. Each gap runs from one agent's last git call to the next agent's first. It is not the 200 ms refresh. I did not find its source.
- After the ask, waiting for 10 more refreshes: 0.95 s.
- Git: 259 calls, 0.24 s.

Fix: find the wait between an agent's exit and the next start and make it a setting, then wait for 2 refreshes instead of 10. Expected total: about 4 s. Under 1 s needs the spec to stop driving the Pi screen and run four real Pi agents. Drive the loop instead and check its requests, through `tf run` or `tf state --json`.

**5. `claude-code/tf-mod-adopted-agent.test.ts` > A start request that takes over a running subagent marks the worktree's state file complete. CI 17.8 s, local 17.0 s.**

- Claude Code with the mod, up to "tests running": 1.5 s.
- Model turns until the subagent runs: 0.25 s.
- Start request until the state file says working: 0.15 s.
- The fixture subagent's Bash command, `node -e "setTimeout(() => {}, 15000)"`: 15.1 s. The session's own command waits the same.

Fix: have both commands wait for a file the spec writes once it sees "working". Expected total: about 2 s. Under 1 s is blocked by Claude Code's 1.5 s start. Sharing one Claude Code session across a file's tests would fix that, at the cost of isolation between tests.

### What the five show

- Fixed waits make up most of their time: 15 s, 15.5 s plus 5 s, 11.5 s plus 6 s, and about 6 s. All of it can go without touching what the specs check from outside (#2367).
- Git is cheap: about 1 ms per call, under 0.6 s per test even at 425 calls. Git fixtures take about 50 ms.
- `tf run` starts in 0.2 s, and Chromium launches in 0.3 s.
- Once the waits are gone, the floors are the processes a spec drives through a pty: the Pi screen at 1.8 s and Claude Code at 1.5 s. 129 `startTf` calls in 78 files start the Pi screen, and 160 `startClaude` calls in 137 files start Claude Code. Together that is about 8 worker-minutes per train of startup alone. **No test that starts either can meet the 1 s target.** That needs a harness change: one session per file, or driving the loop without a screen where the screen is not under test. Kevin should decide that.
- Literal `sleep()` calls in specs add up to 71 s across 43 call sites, before counting how often each runs.

## Strategies, ranked

Minutes are per train and wall-clock, measured against the 31.7-minute median.

| #   | Strategy                                                                | Saves                                                                                                               | Cost                                                                                                                                                | Risk to the gate                                                                                                                                                                            | Needs Kevin                                        |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 1   | Shard the suite across jobs again                                       | ~25 min (measured: 5-7 min wall with 8 shards and budgets beside them, against 25-37 min now)                       | runner-minutes about equal (34.6 against 31.7), but 9 runners at once instead of 1, so fewer trains side by side (#2330)                            | none: same specs                                                                                                                                                                            | yes: overrides #2359 and #2453 (one job per train) |
| 2   | Remove fixed waits: sleeps, fixture delays, `handOver`'s dead-loop wait | 1 min from the top 5 alone; more across the >5 s tail, not measured                                                 | an issue per pattern; spec edits must cite their issue                                                                                              | low, if each wait becomes an event wait and not a shorter sleep                                                                                                                             | no                                                 |
| 3   | Three vitest workers instead of two                                     | ~3 min (#274 measured ~12% less wall at 3)                                                                          | none                                                                                                                                                | low. Two was chosen after a budget timing broke under load (bba1ad049). Budgets now run in their own step, so that reason is gone. Memory: unmeasured; the docs build alone peaks at 1.6 GB | no                                                 |
| 4   | Pty floors: one Claude Code or Pi session per file, or loop-only specs  | up to ~4 min (8 worker-min of startup)                                                                              | harness rework                                                                                                                                      | medium: shared sessions couple tests                                                                                                                                                        | yes, a harness design choice                       |
| 5   | Build only the docs pages the spec checks                               | ~0.3 min                                                                                                            | small                                                                                                                                               | low                                                                                                                                                                                         | no                                                 |
| 6   | Move budgets off the train                                              | 3.7 min                                                                                                             | none                                                                                                                                                | budgets stop gating                                                                                                                                                                         | yes: overrides #2453                               |
| 7   | Run only the specs a batch touches (`pr-tests.mjs`)                     | small: a batch of several PRs mostly touches `packages/twilight-factory/src` or shared files, which runs everything | none                                                                                                                                                | high: name-based mapping misses specs that cover code under another name, and the train is the only gate                                                                                    | yes                                                |
| 8   | Bigger or self-hosted runners (tower)                                   | with 8 vCPU and 4 workers, perhaps half the specs step; not measured                                                | larger runners are billed per minute, where standard runners on a public repo are free. A self-hosted runner on a public repo runs code from any PR | none to the gate; security risk on self-hosted                                                                                                                                              | yes                                                |
| 9   | More caching (pnpm store, image layers, `dist/`, browsers)              | under 0.8 min, the whole setup step                                                                                 | small                                                                                                                                               | none                                                                                                                                                                                        | no                                                 |

Caveat on #1: sharding does not cut CPU time, only wall-clock time. Before #2359, a train used 9 runners for about 6 minutes. Now it uses 1 runner for 32. Train throughput at saturation is about the same either way.

## Keep the data

The per-test numbers here came from a throwaway reporter (`tests/slow-reporter.ts`, added and reverted on this branch). To keep tracking the target, a train could print its slowest tests as a notice. That is not a saved durations file (#2456), but it is close enough that Kevin should decide.
