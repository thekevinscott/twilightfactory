import { CronExpressionParser } from "cron-parser";
import { machine } from "twilight-state-machine";

export type ScheduledState = "NEW_RUN" | "AGENT" | "WAIT";

// The agent machine's state file, plus `due`: the cron fire this run answers.
export interface ScheduledStateFile {
  state: "not-started" | "working" | "complete";
  tries: number;
  pid?: number;
  seen?: string;
  due?: string;
}

export interface ScheduledInput {
  // From agents/<name>/agent.json, read in UTC.
  cron: string;
  stateFile: ScheduledStateFile | undefined;
  // The run is complete, and its pull request is no longer open, or it has no commits and its comment is filed or it wrote none.
  finished: boolean;
  // Epoch milliseconds, so the machine stays pure.
  now: number;
}

export type ScheduledInputs = { [K in keyof ScheduledInput]: AsyncIterable<ScheduledInput[K]> };

// prev() is strictly before currentDate, so a fire at exactly `now` counts.
export const latestFire = (cron: string, now: number): string =>
  CronExpressionParser.parse(cron, { currentDate: new Date(now + 1), tz: "UTC" }).prev().toISOString() ?? "";

export const scheduledState = ({ cron, stateFile, finished, now }: ScheduledInput): ScheduledState => {
  if (stateFile === undefined) { return "NEW_RUN"; }
  if (!finished) { return "AGENT"; }
  if (stateFile.due === undefined) { return "NEW_RUN"; }
  return Date.parse(latestFire(cron, now)) > Date.parse(stateFile.due) ? "NEW_RUN" : "WAIT";
};

export const scheduledMachine = (inputs: ScheduledInputs): AsyncGenerator<ScheduledState, void, undefined> => machine(inputs, scheduledState);
