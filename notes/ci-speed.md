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

## More workers than cores (#2919)

Measured 2026-12-11. The question: since specs mostly wait, would 6 or 8 vitest workers on the 4 vCPU, 16 GB runner cut a train's wall time against today's 3?

### How

- The full suite ran through `tf test` on `pr-tests.yml`, the same runner type and image as a train. It ran in six `--shard`s at each count, because one `tf test` step is capped at 10 minutes. Each shard ran on its own runner, at that worker count.
- A throwaway reporter (`tests/load-reporter.ts`, added and reverted on this branch) printed a notice with the shard's wall time, the runner's peak memory in use (`MemTotal - MemAvailable`, sampled every 0.5 s), its peak 1-minute load average, and the names of failed tests.
- One round: 18 runs from commit `c4d5fd43e`, all started within a minute of each other. Wall time below is the sum of the six shards, so it is worker-minutes on six runners, not a train's real wall time. Each shard pays its own startup and tail, and that cost is the same at every worker count.

### Results

| Workers | Wall, six shards summed | Slowest shard | Peak memory in use | Peak load (4 vCPU) | Failed tests |
| ------- | ----------------------- | ------------- | ------------------ | ------------------ | ------------ |
| 3       | 1,220 s                 | 278 s         | 3.9 GB             | 8.8                | 1            |
| 6       | 1,229 s                 | 323 s         | 4.8 GB             | 17.3               | 8            |
| 8       | 1,165 s                 | 309 s         | 5.6 GB             | 19.1               | 14           |

Per shard, in seconds (3 / 6 / 8 workers): 1/6 201 / 323 / 309; 2/6 179 / 234 / 215; 3/6 278 / 213 / 189; 4/6 156 / 179 / 147; 5/6 193 / 138 / 163; 6/6 213 / 142 / 142.

Failures by count:

- 3 workers: `oversight/tf-mod-left-kept` "Left in the review keeps the review shown". It failed at 6 and 8 too.
- 6 workers adds: `docs/internals-prose`, `docs/incidents`, `reliability/config/timing` ("refresh_ms sets how often tf refreshes its status"), `oversight/tf-mod-epics`, `agent-lifecycle/tf-mod-scheduled-agents`, `oversight/review-server`, `oversight/tf-mod-review-copy-link`.
- 8 workers adds, besides most of those: `oversight/tf-mod-search`, `oversight/review-url-browser`, `oversight/review/review-site-system-start-train`, `oversight/review/review-site-tabs-keep-chat`, `oversight/tf-mod-status-row-keys`, `oversight/tf-mod-dot-colors`, `agent-briefs/chat-context/orchestrator`, `reliability/token/token`.

`docs/internals-prose` failed at 6 and 8 with `Cannot find package 'vue'` from a VitePress build. That looks like two docs builds racing on the shared `.vitepress/.temp` folder when more workers run them at once, not a timing wait.

### What it shows

- **The premise does not hold on this runner.** At 3 workers the load average already peaks near 9 on 4 vCPUs. Specs wait on fixed sleeps, but the processes they start (tf, Claude Code, Chromium, VitePress) keep the CPU busy. At 6 and 8 workers the load doubles while total time stays flat, within 5%. More workers only queue for the same cores.
- **More workers are flakier.** Failures went from 1 at 3 workers to 8 at 6 and 14 at 8. They are the waits and tick bounds `#2810` warns about: pane and review-site specs that time out under load. In a train, each one blames the wrong pull request.
- **Memory is not the limit.** Peak use rose from 3.9 GB to 5.6 GB of 16 GB.
- One round is thin evidence for flake rates, but it is enough here. With no wall-time gain, a second round could not justify a higher count. It would also spend the shared GitHub token: 18 `tf test`s at once hit tf's rate limit, and 15 of them lost track of runs that went on to finish. Read the results from the Actions API instead.

### `test.concurrent`

Not without harness changes, and it would not help on this runner. It adds load the same way more workers do. What blocks it:

- One test proxy per file. Its refusals are drained into one list per file in `afterEach` (`tests/setup.ts` 84-89, `packages/test-proxy/src/index.ts` 98-103), so one test's refusal could fail another test that runs at the same time. Fixtures are already keyed per proxy session, so they would not mix.
- `startLoop`'s port and hand-over waits use `spawnSync` loops for up to 15 s (`tests/loop-swap.ts`). They block the worker, so tests in the same file would run one at a time anyway.
- Some train specs set `process.env.GIT_COMMITTER_DATE` (`merging/trains/run-states`, `main-moves`). About 100 spec files keep state in file-level `let`s.
- 380 of 518 spec files have one or two tests, so there is little to overlap. About 57 files have three or more slow tests and no file-level state, e.g. `merging/trains/breakage`, `oversight/pr-pane/pr-pane-keys` and `agent-lifecycle/issue-agent/dispatch`.

### Decision

The train keeps 3 workers. Neither 6 nor 8 is faster, and both are flakier. Removing the waits (strategy 2 above) cuts CPU and wall time together. After that, more workers might pay off, and this measurement is worth repeating then.
