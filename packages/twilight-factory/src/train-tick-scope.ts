import { AsyncLocalStorage } from 'node:async_hooks';
import type * as gh from 'twilight-gh';

// A train tick past its bound is left running, as its stuck call can't be cancelled. Once that call answers, the tick
// must not push or call GitHub beside the newer tick from its old reads (#2384), so those check the tick's signal first.
const scope = new AsyncLocalStorage<AbortSignal>();

export class LateTickError extends Error {}

export const inTrainTick = <T>(signal: AbortSignal, run: () => Promise<T>) => scope.run(signal, run);

// For what outlives the tick, such as a watcher's timers, which would otherwise carry the tick's signal.
export const outsideTrainTick = <T>(run: () => T) => scope.exit(run);

export const stillCurrent = () => {
  if (scope.getStore()?.aborted) {
    throw new LateTickError('the train tick passed its bound');
  }
};

export const unlessLate = (handle: (error: unknown) => void) => (error: unknown) => {
  if (!(error instanceof LateTickError)) {
    handle(error);
  }
};

const guarded = new WeakSet<ReturnType<typeof gh.client>>();

// The loop's clients are shared, so the check is a no-op outside a train tick.
export const guardLate = (github: ReturnType<typeof gh.client>) => {
  if (!guarded.has(github)) {
    guarded.add(github);
    github.hook.before('request', stillCurrent);
  }
  return github;
};
