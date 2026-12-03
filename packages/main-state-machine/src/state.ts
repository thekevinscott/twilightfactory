// One entry of `gh run list --json status,conclusion,createdAt,headSha`.
export interface Run {
  status: string;
  conclusion: string;
  createdAt: string;
  headSha: string;
}

// Each input is fetched only when the state depends on it.
export interface Inputs<Args extends unknown[] = []> {
  // The latest run, skipping runs that never finished testing. A job timeout reads as `timed_out`.
  lastRun: (...args: Args) => Promise<Run | null>;
  // The head commit of the default branch.
  head: (...args: Args) => Promise<string>;
  // Whether an issue for the red main branch is open.
  openRedIssue: (...args: Args) => Promise<boolean>;
  // Milliseconds to wait after a green run before testing again. Default: an hour.
  interval?: number;
}

export type State = "STOP" | "GO" | "FILE_ISSUE";

const isRed = (run: Run) => run.conclusion === "failure" || run.conclusion === "timed_out";

const HOUR = 60 * 60 * 1000;

const red = async <Args extends unknown[]>(inputs: Inputs<Args>, args: Args, lastRun: Run): Promise<State> => {
  // Only the fix can merge while main is red, so a moved head means the fix landed and needs confirming.
  if (lastRun.headSha !== (await inputs.head(...args))) {
    return "GO";
  }
  return (await inputs.openRedIssue(...args)) ? "STOP" : "FILE_ISSUE";
};

export const state = async <Args extends unknown[]>(
  inputs: Inputs<Args>,
  args: Args,
  now: Date = new Date(),
): Promise<State> => {
  const lastRun = await inputs.lastRun(...args);
  if (lastRun === null) {
    return "GO";
  }
  if (lastRun.status !== "completed") {
    return "STOP";
  }
  if (isRed(lastRun)) {
    return red(inputs, args, lastRun);
  }
  if (now.getTime() - new Date(lastRun.createdAt).getTime() < (inputs.interval ?? HOUR)) {
    return "STOP";
  }
  return lastRun.headSha === (await inputs.head(...args)) ? "STOP" : "GO";
};
