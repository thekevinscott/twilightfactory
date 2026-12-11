# A controlled clock for specs (#1322)

Explored, not built. The question: can specs run tf under a clock they control, so they stop waiting out real timers?

## Verdict

It works for the `node dist/cli.js` processes, in one mode only, and the gain today is small. Don't change the suite yet.
Revisit if the timer-bound specs grow, or if a spec needs to wait minutes or hours.

## How it would work

Start tf with `NODE_OPTIONS=--require <preload>`. The preload installs `@sinonjs/fake-timers` with
`shouldAdvanceTime: true`, so tf's clock still runs at real speed. A spec can then jump it ahead, say by 20s, over a
small control channel: a socket or a signal the preload listens on. The spec stays outside-in, and tf's source gets
no test-only code.

The usual fully frozen clock does not fit. tf's screen redraws on timers, its loop ticks on timers, and the GitHub stub
answers over real sockets. With time frozen, every screen assertion would need a manual tick, and nothing would redraw
between them. Real time plus jumps keeps all of that working and skips only the long waits.

## Where it breaks

- **The mod.** `tests/claude-code.ts` runs the native Claude Code binary, not Node, so `NODE_OPTIONS` never reaches
  the mod. Every `claude-code/tf-mod-*` spec, `tf-mod-bg-job` and `tf-mod-bg-spare` included, is out of reach.
- **Rust and other processes.** dirsql (`agent-table.ts`, `review-files.ts`, `transcripts.ts`) watches files in Rust
  on the real clock. So do git, the systemd stubs and the agents tf spawns. A jump does not move them.
- **Timestamps that cross processes.** The rate-limit specs build `x-ratelimit-reset` from the test's own
  `Date.now()`, and tf compares it to its own `Date.now()` (`packages/gh/src/client.ts`). After a jump the two disagree.
  The spec would have to read tf's clock, or start it at an epoch it chose, and build headers from that.
- **Proving absence.** Most fixed sleeps prove that nothing happens: no GitHub call, no redraw, no answer. After a
  jump, the spec still has to wait for tf's I/O to settle before it can count requests. There is no signal for
  "idle", so a short real sleep stays. It shrinks the wait but does not remove it.
- **Library timers.** Bottleneck and Octokit's throttling capture timer functions when they load. The preload runs
  first, so it should patch them, but Node's built-in `fetch` (undici) keeps its own timers. Untested.

## Which specs it fits

The 50s measured in the issue has mostly gone already. `tf-mod-bg-job` and `tf-mod-bg-spare` no longer sleep (#1320);
`rate-limit.test.ts` waits 8s, not 20s; `merged-fade.test.ts` shrinks its timers through `TF_FADE_MS` and
`TF_FADE_HOLD_MS` to 1-2s per test.

What is left that a fake clock could reach, all in Node processes:

| Spec                                                                                  | Real wait | Kind            |
| ------------------------------------------------------------------------------------- | --------- | --------------- |
| `rate-limit/rate-limit.test.ts`                                                       | ~8s       | until the reset |
| `rate-limit/pacing.test.ts`                                                           | 3s        | absence         |
| `rate-limit/conditional.test.ts`                                                      | 3s        | absence         |
| `run/state-no-reads.test.ts`                                                          | 4s        | absence         |
| `run/main-one-gh.test.ts`, `run/main-tick-reads.test.ts`, `run/changed-burst.test.ts` | 3s each   | absence         |
| `run/changed.test.ts`, `run/state-build-deadline.test.ts`                             | 1-1.5s    | absence         |

About 30s in total, spread over specs that run in parallel, so the wall-clock gain on CI is a few seconds. Only
`rate-limit.test.ts` waits for time itself to pass; every other row is an absence check, where the settle wait stays.
The `Promise.race` timeouts (`state-deadline`, `main-input-deadline`, `tests-due-hangs`, `agent-ends-threads`) cost
time only when the spec fails.

## Cheaper option

The env knobs tf already reads (`TF_REFRESH_MS`, `TF_POLL_MS`, `TF_FADE_MS`, `TF_FADE_HOLD_MS`, `TF_HUNG_MS`, ...)
cover most of what a fake clock would buy, with none of the risks above. `rate-limit.test.ts` could cut its reset to
about 4s with the same assertions. A fake clock earns its cost only for a wait that no knob can shrink, such as a
reset GitHub sets in the future or a deadline measured in hours.
