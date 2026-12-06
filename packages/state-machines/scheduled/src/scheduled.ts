import { machine } from "twilight-state-machine";

export type ScheduledState = "NEW_RUN" | "AGENT" | "WAIT";

export interface ScheduledStateFile {
  state: "not-started" | "working" | "complete";
  tries: number;
  due?: string;
}

export interface ScheduledInput {
  cron: string;
  stateFile: ScheduledStateFile | undefined;
  finished: boolean;
  now: number;
}

export type ScheduledInputs = { [K in keyof ScheduledInput]: AsyncIterable<ScheduledInput[K]> };

export const latestFire = (_cron: string, _now: number): string => "";

export const scheduledState = (_input: ScheduledInput): ScheduledState => "WAIT";

export const scheduledMachine = (inputs: ScheduledInputs): AsyncGenerator<ScheduledState, void, undefined> => machine(inputs, scheduledState);
