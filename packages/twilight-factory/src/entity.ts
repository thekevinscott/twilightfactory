import type * as gh from 'twilight-gh';

// What an entity's machine reruns on (#448). A GitHub endpoint is polled by `packages/gh`, one poll per endpoint however
// many entities watch it, and a webhook ping resets it. The timer stands for inputs no listener reaches: the clock (main's
// `interval_ms`), running processes and git.
export interface Inputs {
  endpoints?: gh.Endpoint[];
  // How often the endpoints are polled.
  watch: number;
  timer?: number;
}

// Every listener hears each machine's run end, so `/api/machines` reads the system tab's view again (#2536, #2701).
const ranListeners = new Set<() => void>();

export const onRan = (listener: () => void) => {
  ranListeners.add(listener);
  return () => {
    ranListeners.delete(listener);
  };
};

// A read the system tab shows changed with no machine run, such as the trains' finished runs (#2817).
export const ran = () => {
  for (const listener of ranListeners) {
    listener();
  }
};

// Machine runs under way, so the loop can tell when it is quiet (#3681).
let runsUnderWay = 0;

export const machineRunning = () => runsUnderWay > 0;

// One machine's rerun. An event only says "rerun": the machine still reads every input fresh, so a missed or doubled
// event changes nothing. Reruns never overlap; events during a run fold into one more run after it.
export const entity = (run: () => Promise<void>) => {
  let running: Promise<void> | undefined;
  let again = false;
  const loop = async () => {
    do {
      again = false;
      await run();
    } while (again);
  };
  return (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    runsUnderWay += 1;
    running = loop().finally(() => {
      running = undefined;
      runsUnderWay -= 1;
      ran();
    });
    return running;
  };
};

// One entity per machine, by name. `ticked` hears each machine's finished runs, counted from 1, failed ones included.
export const entities = <T extends Record<string, () => Promise<void>>>(runs: T, ticked?: (machine: string, count: number) => void) =>
  Object.fromEntries(
    Object.entries(runs).map(([name, run]) => {
      let count = 0;
      const counted = async () => {
        try {
          await run();
        } finally {
          count += 1;
          ticked?.(name, count);
        }
      };
      return [name, entity(counted)];
    }),
  ) as { [K in keyof T]: () => Promise<void> };

// Starts the entity's listeners; returns what stops them.
export const listen = (hub: gh.Subscriptions, { endpoints = [], watch, timer }: Inputs, rerun: () => void) => {
  const unsubscribe = endpoints.map(endpoint => hub.subscribe(endpoint, watch, rerun));
  const interval = timer === undefined ? undefined : setInterval(rerun, timer);
  return () => {
    for (const stop of unsubscribe) {
      stop();
    }
    clearInterval(interval);
  };
};
