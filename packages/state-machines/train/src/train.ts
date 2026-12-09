import { machine } from 'twilight-state-machine';

export type TrainState = 'BUILD' | 'AUTO_MERGE' | 'WAIT';

// An open pull request into main, other than the train PR.
export interface Feeder {
  head: string;
  // Its head is in main.
  merged: boolean;
  // GitHub says it doesn't merge cleanly into main.
  conflicting: boolean;
}

// The open pull request from `train` into main.
export interface Train {
  // The required check on train's head; pending until it has finished, including before it starts.
  ci: 'pending' | 'success' | 'failure';
  // Train doesn't contain main's head.
  behind: boolean;
  autoMerge: boolean;
  // Feeder heads merged into train since main, from git.
  riders: string[];
  // Feeder heads the last build tried and couldn't merge, as BUILD wrote them in the train PR's body.
  leftOut: string[];
}

export interface TrainInput {
  feeders: Feeder[];
  train: Train | null;
}

export type TrainInputs = { [K in keyof TrainInput]: AsyncIterable<TrainInput[K]> };

const candidates = (feeders: Feeder[]): Feeder[] => feeders.filter(f => !(f.merged || f.conflicting));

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

export const trainState = ({ feeders, train }: TrainInput): TrainState => {
  if (train === null) {
    return candidates(feeders).length > 0 ? 'BUILD' : 'WAIT';
  }
  if (train.ci === 'pending') {
    return 'WAIT';
  }
  // A failed train with riders splits, or holds its culprit, before main moving can rebuild it: a failed run is never
  // retried (#1961, #2273).
  if (train.behind && !(train.ci === 'failure' && train.riders.length > 0)) {
    return 'BUILD';
  }
  if (!train.autoMerge) {
    return 'AUTO_MERGE';
  }
  // A passed train lands on auto-merge; anything new waits for the next one.
  if (train.ci === 'success') {
    return 'WAIT';
  }
  return stale(feeders, train) ? 'BUILD' : 'WAIT';
};

export const trainMachine = (inputs: TrainInputs): AsyncGenerator<TrainState, void, undefined> => machine(inputs, trainState);
