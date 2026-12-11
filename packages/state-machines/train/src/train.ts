import { machine } from 'twilight-state-machine';

export type TrainState = 'BUILD' | 'AUTO_MERGE' | 'NEXT' | 'WAIT';

// An open pull request into main, other than the train PR.
export interface Feeder {
  head: string;
  // Its head is in main.
  merged: boolean;
  // GitHub says it doesn't merge cleanly into main.
  conflicting: boolean;
  // Milliseconds since its head was committed.
  waited: number;
}

// The open pull request from `train` into main.
export interface Train {
  // The required check on train's head; pending until it has finished, including before it starts. Cancelled is
  // neither passed nor failed (#2232).
  ci: 'pending' | 'success' | 'failure' | 'cancelled';
  // GitHub says the train PR doesn't merge cleanly into main. Main moving alone rebuilds nothing (#2462).
  conflicting: boolean;
  autoMerge: boolean;
  // Feeder heads merged into train since main, from git.
  riders: string[];
  // Feeder heads the last build tried and couldn't merge, as BUILD wrote them in the train PR's body.
  leftOut: string[];
}

export interface TrainInput {
  feeders: Feeder[];
  train: Train | null;
  // A train run waits for a runner, or tf started one this tick: another would only queue behind it (#2330).
  runnersFull?: boolean;
  // Kevin asked for the next train now, from the system tab, so the waiting ones needn't wait 30 minutes (#2732).
  asked?: boolean;
}

export type TrainInputs = { [K in keyof TrainInput]: AsyncIterable<TrainInput[K]> };

const candidates = (feeders: Feeder[]): Feeder[] => feeders.filter(f => !(f.merged || f.conflicting));

// Picked without measuring a train run (#2217).
export const NEXT_AFTER_MS = 30 * 60_000;

// Pull requests that pile up behind a train in flight ride a train of their own, built from main, once one has
// waited long enough. Counting them instead started many small trains side by side (#2217, #2618).
const overflowing = (feeders: Feeder[], { riders }: Train, asked = false): boolean => {
  const onTrain = new Set(riders);
  return candidates(feeders).some(f => !onTrain.has(f.head) && (asked || f.waited > NEXT_AFTER_MS));
};

// A failed train with riders is rebuilt only once they have all left: split off, held, pushed or closed. Until then
// fix trains take them first (#1954, #1961, #1975).
const stale = (feeders: Feeder[], { riders, leftOut }: Train): boolean => {
  const heads = new Set(feeders.map(f => f.head));
  if (riders.length > 0) {
    return riders.every(head => !heads.has(head));
  }
  const tried = new Set(leftOut);
  return candidates(feeders).some(f => !tried.has(f.head));
};

const decide = ({ feeders, train, asked = false }: TrainInput): TrainState => {
  if (train === null) {
    return candidates(feeders).length > 0 ? 'BUILD' : 'WAIT';
  }
  if (train.ci === 'pending') {
    return overflowing(feeders, train, asked) ? 'NEXT' : 'WAIT';
  }
  // A cancelled run tested nothing, so the train is rebuilt to run again rather than split (#2232).
  if (train.conflicting || train.ci === 'cancelled') {
    return 'BUILD';
  }
  if (!train.autoMerge) {
    return 'AUTO_MERGE';
  }
  // A passed train lands on auto-merge; anything new waits for the next one.
  if (train.ci === 'success') {
    return asked && overflowing(feeders, train, true) ? 'NEXT' : 'WAIT';
  }
  return stale(feeders, train) ? 'BUILD' : 'WAIT';
};

// BUILD and NEXT each start a train run, so they wait while the runners are full (#2330).
export const trainState = (input: TrainInput): TrainState => {
  const state = decide(input);
  return input.runnersFull && (state === 'BUILD' || state === 'NEXT') ? 'WAIT' : state;
};

export const trainMachine = (inputs: TrainInputs): AsyncGenerator<TrainState, void, undefined> => machine(inputs, trainState);
