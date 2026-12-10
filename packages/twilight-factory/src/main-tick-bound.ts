import { inTrainTick } from './train-tick-scope.js';

const MAIN_TICK = 60 * 1000;
// A train tick fetches, merges and pushes every open pull request, so it gets longer than main's. Picked without measuring.
const TRAIN_TICK = 5 * 60 * 1000;

export const mainTickMs = () => Number(process.env.TF_MAIN_TICK_MS) || MAIN_TICK;
export const trainTickMs = () => Number(process.env.TF_TRAIN_TICK_MS) || TRAIN_TICK;

// A tick that never settles would hold every later one, since reruns fold into it (#1575, #2383). Past the bound it fails and the next runs.
// Its signal aborts then, for a tick that must stop writing once it wakes (#2384).
export const boundedTick =
  (run: (signal: AbortSignal) => Promise<void>, late: (seconds: number) => void, boundMs: () => number = mainTickMs, ended?: () => void) =>
  async () => {
    const bound = boundMs();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'late'>(resolve => {
      timer = setTimeout(() => resolve('late'), bound);
    });
    const running = run(controller.signal);
    const result = await Promise.race([running, timeout]).finally(() => clearTimeout(timer));
    if (result === 'late') {
      controller.abort();
      late(bound / 1000);
      void running.then(
        () => ended?.(),
        () => ended?.(),
      );
    }
  };

// A train tick past its bound pushes nothing and calls GitHub no more once it wakes (#2384).
// `ended` hears when a late tick's run finally settles, so a spec can wait it out (#2757).
export const boundedTrainTick = (run: () => Promise<void>, late: (seconds: number) => void, ended?: () => void) =>
  boundedTick(signal => inTrainTick(signal, run), late, trainTickMs, ended);
