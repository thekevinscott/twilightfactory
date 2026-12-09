import { machine } from "twilight-state-machine";

export type SystemState = "GO" | "STOP";

// The last `tests.yml` run on `main`, as `gh run list --json status,conclusion,createdAt,headSha` gives it.
export interface Run {
  status: string;
  conclusion: string;
  createdAt: string;
  headSha: string;
}

export interface SystemInput {
  lastRun: Run | null;
  head: string;
  // Main's head has the same tree as the latest merged fix, and that fix's own tests.yml run passed (#498).
  fixPassed: boolean;
}

export type SystemInputs = { [K in keyof SystemInput]: AsyncIterable<SystemInput[K]> };

export const systemState = ({ lastRun, head, fixPassed }: SystemInput): SystemState => {
  if (lastRun === null) { return "GO"; }
  if (lastRun.status !== "completed") { return "STOP"; }
  if (lastRun.headSha === head) { return "STOP"; }
  // GitHub reports a job timeout as `cancelled`, so anything but success is red.
  return lastRun.conclusion !== "success" && fixPassed ? "STOP" : "GO";
};

export const systemMachine = (inputs: SystemInputs): AsyncGenerator<SystemState, void, undefined> => machine(inputs, systemState);
