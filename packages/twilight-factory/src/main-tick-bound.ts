const MAIN_TICK = 60 * 1000;

// A tick that never settles would hold every later one, since reruns fold into it (#1575). Past the bound it fails and the next runs.
export const boundedTick = (run: () => Promise<void>, late: (seconds: number) => void) => async () => {
  const bound = Number(process.env.TF_MAIN_TICK_MS) || MAIN_TICK;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'late'>(resolve => {
    timer = setTimeout(() => resolve('late'), bound);
  });
  const result = await Promise.race([run(), timeout]).finally(() => clearTimeout(timer));
  if (result === 'late') {
    late(bound / 1000);
  }
};
