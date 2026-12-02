// One entry of `gh run list --json status,conclusion,createdAt,headSha`.
export interface Run {
  status: string;
  conclusion: string;
  createdAt: string;
  headSha: string;
}

// Each input is fetched only when the state depends on it.
export interface Inputs<Args extends unknown[] = []> {
  // The latest run of either kind, plain or measured, skipping runs that never finished testing. A job timeout reads as `timed_out`.
  lastRun: (...args: Args) => Promise<Run | null>;
  lastMeasuredRun: (...args: Args) => Promise<Run | null>;
  // The head commit of the default branch.
  head: (...args: Args) => Promise<string>;
  // Whether an issue for the red main branch is open.
  openRedIssue: (...args: Args) => Promise<boolean>;
  // Whether the last run's code passed in another full run of the same kind, such as the branch run of the pull request it merged.
  passedElsewhere: (...args: Args) => Promise<boolean>;
  // Milliseconds to wait after a green run before testing again, and between measured runs. Defaults: an hour, a day.
  interval?: number;
  measuredInterval?: number;
}

export type State = "STOP" | "GO_PLAIN" | "GO_MEASURED" | "FILE_ISSUE" | "FILE_FLAKE";

const isRed = (run: Run) => run.conclusion === "failure" || run.conclusion === "timed_out";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const red = async <Args extends unknown[]>(inputs: Inputs<Args>, args: Args, lastRun: Run): Promise<State> => {
  // Only the fix can merge while main is red, so a moved head means the fix landed and needs confirming.
  if (lastRun.headSha !== (await inputs.head(...args))) {
    const lastMeasuredRun = await inputs.lastMeasuredRun(...args);
    return lastMeasuredRun !== null && isRed(lastMeasuredRun) ? "GO_MEASURED" : "GO_PLAIN";
  }
  if (await inputs.openRedIssue(...args)) {
    return "STOP";
  }
  // The same code passed elsewhere, so the failure is a flake: its issue links both runs and the fix targets the flake's cause.
  return (await inputs.passedElsewhere(...args)) ? "FILE_FLAKE" : "FILE_ISSUE";
};

export const state = async <Args extends unknown[]>(
  inputs: Inputs<Args>,
  args: Args,
  now: Date = new Date(),
): Promise<State> => {
  const lastRun = await inputs.lastRun(...args);
  if (lastRun === null) {
    return "GO_MEASURED";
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
  const lastMeasuredRun = await inputs.lastMeasuredRun(...args);
  // A fix confirmed by a plain run says nothing about the speed or memory failure it followed.
  if (lastMeasuredRun !== null && isRed(lastMeasuredRun)) {
    return "GO_MEASURED";
  }
  if (lastRun.headSha === (await inputs.head(...args))) {
    return "STOP";
  }
  if (lastMeasuredRun === null || now.getTime() - new Date(lastMeasuredRun.createdAt).getTime() >= (inputs.measuredInterval ?? DAY)) {
    return "GO_MEASURED";
  }
  return "GO_PLAIN";
};
