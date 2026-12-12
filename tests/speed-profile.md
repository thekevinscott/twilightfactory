# Where the slow specs spend their time (#3654)

Written 2026-12-11. Kevin's goal: a mean test time under 0.1 s.

## Baseline

From main's run 48920747977 (f2ef049), quoted in #3654:

| Folder          | Summed  | Tests | Per test |
| --------------- | ------- | ----- | -------- |
| oversight       | 1,448 s | 528   | 2.74 s   |
| merging         | 619 s   | 160   | 3.87 s   |
| agent-lifecycle | 545 s   | 166   | 3.28 s   |
| reliability     | 449 s   | 166   | 2.71 s   |
| guardrails      | 57 s    | 221   | 0.26 s   |
| agent-briefs    | 36 s    | 1,204 | 0.03 s   |
| All             | 3,469 s | 2,619 | 1.32 s   |

A 0.1 s mean at today's count is 262 s summed. Track the summed time beside the mean: 1,000 new 0.03 s tests would drop the mean to 0.96 s while making nothing faster.

## How these numbers were made

CI keeps no per-test timings, and this agent has no GitHub access. So the breakdowns below are estimates from reading each spec and its harness, priced with the unit costs measured in `notes/ci-speed.md`:

| Unit                                          | Cost                                                                                                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pi screen (`startTf`), start to status row    | 1.8 s, plus about 0.2 s for "checking" to clear                                                                                                                    |
| Claude Code with the mod (`startClaude`)      | 1.5 s, plus about 0.3-0.4 s for the `tf run` loop it starts first and waits on synchronously (`tests/claude-code.ts` `startLoop`, `tests/loop-swap.ts` `handOver`) |
| `tf run` to its socket                        | 0.2-0.3 s                                                                                                                                                          |
| One-shot tf CLI call (`tf state`, `tf issue`) | 0.1-0.3 s                                                                                                                                                          |
| Chromium launch                               | 0.3 s, already once per file in 87 of 88 files                                                                                                                     |
| `tf review-server` to URL, plus page load     | about 0.6 s                                                                                                                                                        |
| Git fixture                                   | 0.05-0.25 s; one git call is about 1 ms                                                                                                                            |

A local profiler run was started and then stopped: local spec runs were refused partway. Its one usable data point agrees with the table: `tf run` answered on its socket after about 0.3 s, and one `tf issue` call took 0.1-0.28 s.

These costs are from an idle box. A train runs three workers on 4 vCPUs at a load near 9 (`notes/ci-speed.md`), so the CPU-bound parts take longer there. The bottom-up estimates come to roughly 60-70% of the measured sums. Removing a process start-up should save more on CI than its idle cost. Removing a fixed wait saves exactly its length.

## Where a slow test's seconds go

Each line gives start-ups / fixture / tick waits / fixed waits, in seconds per test.

### oversight (2.74 s per test)

- **Claude Code per test.** 86 files, 154 tests. Only 9 files share a session (`claudeSession`), covering about 26 tests. The other ~128 tests each start Claude Code and a loop: about 2.3 s before their first assertion.
- **Pi per test.** 27 files, 85 tests. None shares a screen.
- **Review site.** Chromium starts once per file, but `tf review-server` and the page start in about 181 tests.

Sampled tests:

- `tf-mod.test.ts` (16 tests, about 46 s). 13 start their own Claude Code: 2.3 / 0.05 / 0.1-0.4 / 0, so 2.4-2.8 s each. "purple fade" takes 6.9 s: 2.3 / 0.05 / 1.1 / 3.0 (fade hold plus fade).
- `pr-pane/pr-pane-keys.test.ts`, `pr-pane/pr-pane.test.ts`, `pr-pane/epics.test.ts`, `state/basic.test.ts` (32 tests). Each test is 2.05 / 0.05 / 0.1 / 0, so 2.1-2.5 s: nearly all Pi start-up.
- `review/review-site-mod-pane.test.ts` (9 tests). Six take about 1.0 s. Three take 3.8-5.3 s, waiting on the site's fixed 3 s pane poll (`review-site/pane-keys.js`, `review-page.js`) and a 1.5 s fade.
- `review/review-site-pane-poll.test.ts`: 3 tests, about 7 s each, 6 s of them two 3 s site polls.
- `review/review-site-system-motion.test.ts`: 3 tests wait a fixed 6 s `WATCH_MS`.
- `tf-mod-status-menu.test.ts`: "loaded Up" is about 11.5 s: 6 / 0.05 / 4 / 1.5. CPU burners slow Claude Code's start on purpose (#2855).

### merging (3.87 s per test)

- **Every test starts its own `tf run`.** That is 144 start calls. Start-up is cheap (0.3 s) and fixtures are 0.05-0.15 s.
- **Most of the time is waiting for ticks.** `runLoop` in `merging/train/train-loop.ts` defaults to `TF_REFRESH_MS=2000`, and about 85 tests use it. Many tests prove that nothing happens by waiting a count of ticks: 8 tests wait 6 or more, 6 wait 4, and 5 more wait "settled plus 4 or 6". At 2-3 s a tick, that is 6-18 s per test.

Sampled tests:

- `train/train-cancelled`, `fix-train-in-flight`, `fix-train-rebuild-tick`: about 11 s each, 10.5 s of it ticks.
- `train/train-left-out`: about 19 s, 18 s of it `settled + 6` at a 3 s refresh.
- `train/failing-main` (4 tests): about 7 s each.
- `delivery/push`, `delivery/issue-pull-request`: 3 s, or about 9 s with `moreTicks`. Every delivery test first waits one full refresh: the issue machine does not tick at start (`packages/twilight-factory/src/core.ts`, `setInterval(issues.tick, refresh)`).
- `delivery/delivered-reads`: a literal `sleep(8000)`.
- `trains/` (`run-states`, `main-moves`, `feeders`): 3-3.5 s each at a 200 ms refresh. Their env leaves `TF_WATCH_MS` unset, so the watch runs at its 5 s default (`config.ts`).
- `train/train-tick-late`: about 11 s, from a 1.5 s tick bound plus an 8 s delayed read. The sleeps in `notes/ci-speed.md` are gone.
- `train/train-tick-bound`: about 8 s, 6 s of it the bound.
- `trains/breakage` (8 tests): each starts Pi though most never read the screen, about 4 s each.
- **Unexplained:** gaps of 1-2.4 s before a train's next push. A likely cause is a queued read behind a stalled one, but this is not confirmed.

### agent-lifecycle (3.28 s per test)

- **Pi per test.** 56 tests, none shared.
- **Claude Code per test.** 31 tests; one file shares a session.

Sampled tests:

- `worktrees/worktrees.test.ts` (22 tests, about 50 s): 1.8 / 0.05-0.2 / 0.2-1.2 / 0, so 2.1-2.4 s each. The specs check the sweep's output, not the screen.
- `issue-agent/dispatch.test.ts` (9 tests, about 48 s):
  - The cap test is 16 s: 1.8 s of Pi, 4 agents at 0.6 s, 6 s of gaps between one agent's exit and the next start, and 10 refreshes.
  - "a twice" waits out a fixture's `sleep 5`.
  - The exit-to-start gap is not in tf's `src`. tf hears the exit from pi-subagents' async-complete event, so the gap is likely that package's status poll. Not confirmed.
- `implementors/scheduled-runs`, `scheduled-merged-brief`, `scheduled-agents` (15 tests at a 3 s interval): about 3.4 s each. The scheduled machine does not tick at start, so the first run waits a full interval (`core.ts`).
- `tf-mod-agent-start-once`: about 14 s, 9 s of it fixed (`sleep(1000)` ×6 and `sleep(3000)`).
- `tf-mod-quiet-agent`, `tf-mod-idle-agent`: `TF_HUNG_MS` of 8 s and 3 s.
- `agent-starts/issue-pickup` (2 tests): a fixed 3 s each.
- `tf-mod-adopted-agent`: now about 5 s. Its fixture waits on a release file, so the 15 s in `notes/ci-speed.md` is gone.

### reliability (2.71 s per test)

- **Claude Code per test.** 34 tests in 26 files, and none uses `claudeSession`. 32 of them also start a loop.
- **Pi per test.** 25 starts.
- **No builds run.** The "rebuilds" copy `dist`.

Sampled tests:

- `stall-retry.test.ts` (2 tests): 8.4 s each. They wait out `STALL_MS = 8000` in `src/state.ts`, which has no env knob.
- `run/main-fixer.test.ts`: one test is a literal `sleep(8000)`.
- `run/one-dispatch-per-go.test.ts`: 6 s `AFTER_DISPATCH_MS`.
- `rate-limit/rate-limit.test.ts`: about 9.5 s, with 6 s waiting for a reset set 8 s ahead.
- `run/pull-build.test.ts`: about 9.6 s:
  - a fixture `after_pull` that runs `sleep 6`;
  - about 3 s of `watchCode` checks (1 s apart, 3 matching reads, `src/code-version.ts`, no knob).
- `hot-reload/hot-reload.test.ts` (2 tests): about 5.5 s each, 1.8 s of Pi and about 3 s of `watchCode`.
- `rate-limit/poll-pace.test.ts` (2 tests): 5 s each, 50 polls at 100 ms.
- `run/changed-burst.test.ts`: about 6 s of 100 ms watches and sleeps.
- `run/spec-loop-socket.test.ts`: waits about 4.7 s for `OWN_SOCKET_MS = 5000` (`src/active-session.ts`).
- `token/token.test.ts` (4 tests): 5 Pi starts, about 9 s of start-up.

### What the four folders share

| Bucket                                                                                                                      | Share of the four folders' 3,061 s (estimated) |
| --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Process start-ups (Pi about 176 per-test starts, Claude Code about 190, `tf run` and the review server in most of the rest) | about 40%                                      |
| Waiting on ticks and polls (slow refresh in specs, no first tick at start, "N more ticks" to prove nothing happens)         | about 30%                                      |
| Fixed waits (literal sleeps, fixture sleeps, hard-coded tf constants with no env knob, site polls and fades)                | about 15%                                      |
| Fixture setup (git, fixture folders, proxy)                                                                                 | under 5%                                       |
| CPU contention on the runner, beyond idle cost                                                                              | the rest                                       |

Fixture setup is not worth templating. Copying prebuilt repos instead of building them would save about 0.05-0.1 s per test, 10-20 s in all.

## Changes ranked by summed seconds saved

Each estimate is CI seconds summed over the suite. They overlap: the first three each shrink the same tests. All keep specs black box (#2367). They need either harness changes in `tests/` or tf env knobs that a spec sets from outside, as it already sets `TF_REFRESH_MS`.

| #   | Change                                                                                                                                                                                                          | Where                                                                                              | Saves                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------- |
| 1   | Faster ticks in specs: `runLoop`'s default refresh 2000 → 500 ms; `TF_WATCH_MS` set in the `trains/` env; the 3 s scheduled intervals cut to 500 ms where only the first tick matters                           | `merging/train/train-loop.ts`, `merging/trains/train-harness.ts`, `agent-lifecycle/implementors/*` | 250-300 s             |
| 2   | A first tick at loop start for the issue and scheduled machines, so no test waits one interval before tf acts. A tf change, which also helps the product                                                        | `packages/twilight-factory/src/core.ts`                                                            | 80-120 s, on top of 1 |
| 3   | One Pi screen per file, like `claudeSession`, for tests that read the screen; `runTf` for tests that never read it (`worktrees`, `trains/breakage`, `token`, most of `dispatch`)                                | `tests/setup.ts`, the specs                                                                        | 200-280 s             |
| 4   | More `claudeSession` files: group one-test `tf-mod-*` specs by fixture, and switch fixtures in a session with `proxyEnv` plus a journal `changed:` line (about 0.4 s) rather than a new session (about 2.3 s)   | oversight, reliability, agent-lifecycle `tf-mod-*`                                                 | 180-240 s             |
| 5   | Event waits instead of fixed ones: sleeps, fixture `sleep N`, "N more ticks" waits that count `tf run --ticks` lines instead, and Playwright's `page.clock` for the review site's 3 s poll and 6 s motion watch | across all four                                                                                    | 130-170 s             |
| 6   | Env knobs for tf constants specs wait out today: `STALL_MS`, `watchCode`'s 1 s, `OWN_SOCKET_MS`, the agent-exit gap in pi-subagents                                                                             | `src/state.ts`, `src/code-version.ts`, `src/active-session.ts`                                     | 40-60 s               |
| 7   | One `tf review-server` per file where every `/api` route is stubbed with `page.route`                                                                                                                           | `oversight/review/*`                                                                               | about 60 s            |
| 8   | Start Claude Code alongside its loop's socket wait, not after it                                                                                                                                                | `tests/claude-code.ts`                                                                             | about 50 s            |
| 9   | Fixture templates copied instead of built                                                                                                                                                                       | `merging/trains/train-repos.ts`, `tests/setup.ts` `gitRepo`                                        | 10-20 s               |

All nine would bring the four folders from 3,061 s to roughly 1,400-1,700 s. The suite would then take 1,800-2,100 s, a mean near 0.7-0.8 s. That is still seven times the target.

## What 0.1 s would take

The heavy folders hold 1,020 tests. Even if every other test took nothing, they would need about 0.25 s each, so a heavy test can start at most one `tf run` and wait for at most one fast tick. No test can start Pi (1.8 s) or Claude Code (1.5 s) and count toward it. The changes above keep one tf process per test, or one screen per file, so they stop near 0.7 s.

Reaching 0.1 s means specs drive a tf that is already running:

- one loop per spec file, with each test switching its fixture and waiting for one tick;
- one screen per folder or per worker, not per file;
- fast tick defaults whenever a spec sets an env flag.

That makes tests share state, which is what one-start-per-test isolation exists to prevent, and #3295 shows the flakes that sharing brings. This is a harness design choice for Kevin, and it should follow changes 1-5. A cheaper route to a lower mean, splitting each test into many small ones, would lower the mean without cutting the summed time. The summed time above is the number to watch.

## What this report could not measure

- Per-test CI timings. A train that saved vitest's JSON report would settle every estimate above.
- The 1-2.4 s gap before a train's next push in `merging/train`.
- The gap between an agent's exit and the next start in `dispatch`.
