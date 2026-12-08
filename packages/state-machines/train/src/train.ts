import { machine } from "twilight-state-machine";

export type TrainState = "BUILD" | "AUTO_MERGE" | "WAIT";

export interface Feeder {
  head: string;
  merged: boolean;
  conflicting: boolean;
}

export interface Train {
  ci: "pending" | "success" | "failure";
  behind: boolean;
  autoMerge: boolean;
  riders: string[];
  leftOut: string[];
}

export interface TrainInput {
  feeders: Feeder[];
  train: Train | null;
}

export type TrainInputs = { [K in keyof TrainInput]: AsyncIterable<TrainInput[K]> };

export const trainState = (_: TrainInput): TrainState => "WAIT";

export const trainMachine = (inputs: TrainInputs): AsyncGenerator<TrainState, void, undefined> => machine(inputs, trainState);
