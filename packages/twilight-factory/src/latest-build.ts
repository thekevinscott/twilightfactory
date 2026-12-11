import { setTimeout as sleep } from 'node:timers/promises';
import type { Warning } from './main-label.js';

// A build reads GitHub, whose queue can hold it past the mod's wait (#1231, #1352). A read starts the next build and
// answers with it if it is quick, else with the last one built; only the first read waits for one. Answering the last
// one at once showed a closed issue open until the pane's next read (#1573).
const QUICK_MS = 500;
// A build that never finishes would be joined by every read forever (#1237). Past this it is dropped and reported.
export const BUILD_MS = 30_000;

class DeadlinePassed extends Error {}

export const latest = (build: () => Promise<object>, buildMs: number) => {
  let last: { builtAt: string; warnings?: object[] } | undefined;
  let missed: DeadlinePassed | undefined;
  let building: Promise<object> | undefined;
  const deadline = () =>
    sleep(buildMs, undefined, { ref: false }).then(() => {
      throw new DeadlinePassed(`the state build passed its ${buildMs}ms deadline`);
    });
  const rebuild = () => {
    // builtAt lets the pane tell an earlier snapshot from a fresh one (#1238).
    building ??= Promise.race([build(), deadline()])
      .then(
        value => {
          last = { ...value, builtAt: new Date().toISOString() };
          missed = undefined;
          return last;
        },
        (error: unknown) => {
          if (error instanceof DeadlinePassed) {
            missed = error;
          }
          throw error;
        },
      )
      .finally(() => {
        building = undefined;
      });
    return building;
  };
  const late: Warning = { kind: 'deadline', text: 'GitHub is slow: the last read passed its deadline' };
  return () => {
    const shown = last;
    // A dropped build is reported once, on the read after it, which starts no build; the next read builds afresh (#1352).
    if (shown && missed) {
      missed = undefined;
      return Promise.resolve({ ...shown, warnings: [late, ...(shown.warnings ?? [])] });
    }
    const fresh = rebuild();
    if (!shown) {
      return fresh;
    }
    const quick = fresh.catch(() => undefined);
    return Promise.race([quick, sleep(QUICK_MS, undefined, { ref: false })]).then(built => built ?? shown);
  };
};
