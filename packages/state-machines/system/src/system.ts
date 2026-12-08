import { machine } from "twilight-state-machine";

export type SystemState = "GO" | "STOP" | "FILE_ISSUE";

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
  redIssueOpen: boolean;
  // Main's head has the same tree as the latest merged fix, and that fix's own tests.yml run passed (#498).
  fixPassed: boolean;
  // Whether a green run is old enough to test main again; tf computes it, so the machine stays pure.
  testsDue: boolean;
  // `merge = "train"`: a failed run blocks only its own train, so no red issue is filed (#1736).
  train: boolean;
}

export type SystemInputs = { [K in keyof SystemInput]: AsyncIterable<SystemInput[K]> };

export const systemState = ({ lastRun, head, redIssueOpen, fixPassed, testsDue, train }: SystemInput): SystemState => {
  if (lastRun === null) { return "GO"; }
  if (lastRun.status !== "completed") { return "STOP"; }
  // GitHub reports a job timeout as `cancelled`, so anything but success is red.
  const newCommits = lastRun.headSha !== head;
  if (lastRun.conclusion !== "success") {
    if (newCommits) { return fixPassed ? "STOP" : "GO"; }
    return redIssueOpen || train ? "STOP" : "FILE_ISSUE";
  }
  if (!testsDue) { return "STOP"; }
  return newCommits ? "GO" : "STOP";
};

export const systemMachine = (inputs: SystemInputs): AsyncGenerator<SystemState, void, undefined> => machine(inputs, systemState);
