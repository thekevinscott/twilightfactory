import type { GH } from './gh.js';
import type { GHEvents } from './gh-events.js';

// A listener as an async iterable of each event's data, for a machine input. `return` (a `break`) unsubscribes.
export const stream = <K extends keyof GHEvents>(source: GH, type: K): AsyncIterableIterator<GHEvents[K]> => {
  const buffered: GHEvents[K][] = [];
  let waiting: ((result: IteratorResult<GHEvents[K], undefined>) => void) | undefined;
  let done = false;
  const off = source.on(type, ({ data }) => {
    if (waiting) {
      const resolve = waiting;
      waiting = undefined;
      resolve({ value: data, done: false });
      return;
    }
    buffered.push(data);
  });
  const end = { value: undefined, done: true } as const;
  const iterator: AsyncIterableIterator<GHEvents[K]> = {
    [Symbol.asyncIterator]: () => iterator,
    next: () => {
      if (buffered.length > 0) {
        return Promise.resolve({ value: buffered.shift() as GHEvents[K], done: false });
      }
      if (done) {
        return Promise.resolve(end);
      }
      return new Promise(resolve => {
        waiting = resolve;
      });
    },
    return: () => {
      done = true;
      off();
      waiting?.(end);
      waiting = undefined;
      return Promise.resolve(end);
    },
  };
  return iterator;
};
