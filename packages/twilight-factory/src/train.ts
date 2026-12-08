// `failed`: the train's head has a failed tests.yml run. Derived each tick, never stored (#1731).
export interface Train { name: string; failed: boolean; pullRequests: number[] }

export interface TrainPick { train: string; cut: boolean }

const trainNumber = (name: string) => Number(name.slice("train/".length));

// `cut` means the train is new and its branch is cut from main.
export const trainFor = (pullRequest: number, trains: Train[]): TrainPick => {
  const current = trains.find((train) => train.pullRequests.includes(pullRequest));
  if (current) { return { train: current.name, cut: false }; }
  const ordered = trains.toSorted((a, b) => trainNumber(a.name) - trainNumber(b.name));
  const latest = ordered.at(-1);
  if (latest && !latest.failed) { return { train: latest.name, cut: false }; }
  return { train: `train/${latest ? trainNumber(latest.name) + 1 : 1}`, cut: true };
};
