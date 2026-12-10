const MAIN_TICK = 60 * 1000;
// A train tick fetches, merges and pushes every open pull request, so it gets longer than main's. Picked without measuring.
const TRAIN_TICK = 5 * 60 * 1000;

export const mainTickMs = () => Number(process.env.TF_MAIN_TICK_MS) || MAIN_TICK;
export const trainTickMs = () => Number(process.env.TF_TRAIN_TICK_MS) || TRAIN_TICK;

// A tick that never settles would hold every later one, since reruns fold into it (#1575, #2383). Past the bound it fails and the next runs.
export const boundedTick =
  (run: () => Promise<void>, late: (seconds: number) => void, boundMs: () => number = mainTickMs) =>
  async () => {
    const bound = boundMs();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'late'>(resolve => {
      timer = setTimeout(() => resolve('late'), bound);
    });
    const result = await Promise.race([run(), timeout]).finally(() => clearTimeout(timer));
    if (result === 'late') {
      late(bound / 1000);
    }
  };
