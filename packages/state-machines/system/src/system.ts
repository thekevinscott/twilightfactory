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
  // `merge` in .twilightfactory.toml; "main" when unset (#1726).
  merge?: "main" | "train";
  // The open train: its branch, head and its last tests.yml run; null when none is open.
  train?: Train | null;
}

export interface Train {
  branch: string;
  head: string;
  lastRun: Run | null;
}

export interface SystemDecision {
  state: SystemState;
  // The branch GO dispatches tests.yml on.
  ref: string;
}

export type SystemInputs = { [K in keyof SystemInput]: AsyncIterable<SystemInput[K]> };

export const systemState = ({ lastRun, head, redIssueOpen, fixPassed, testsDue }: SystemInput): SystemState => {
  if (lastRun === null) { return "GO"; }
  if (lastRun.status !== "completed") { return "STOP"; }
  // GitHub reports a job timeout as `cancelled`, so anything but success is red.
  const newCommits = lastRun.headSha !== head;
  if (lastRun.conclusion !== "success") {
    if (newCommits) { return fixPassed ? "STOP" : "GO"; }
    return redIssueOpen ? "STOP" : "FILE_ISSUE";
  }
  if (!testsDue) { return "STOP"; }
  return newCommits ? "GO" : "STOP";
};

// With merge = "train", main only holds green trains, so the open train's head is what gets tested (#1728).
export const systemDecision = (input: SystemInput): SystemDecision => {
  if (input.merge !== "train") { return { state: systemState(input), ref: "main" }; }
  const { train } = input;
  if (!train || train.head === input.head) { return { state: "STOP", ref: "main" }; }
  return { state: systemState({ ...input, lastRun: train.lastRun, head: train.head }), ref: train.branch };
};

export const systemMachine = (inputs: SystemInputs): AsyncGenerator<SystemState, void, undefined> => machine(inputs, systemState);
