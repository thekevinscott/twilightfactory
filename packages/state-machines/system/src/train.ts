import type { Run } from "./system.js";

export type TrainState = "LAND" | "REBUILD" | "WAIT";

export interface OpenTrain {
  branch: string;
  head: string;
  lastRun: Run | null;
  // Main's head is an ancestor of the train's head, so main can fast-forward to it.
  fastForward: boolean;
}

export interface TrainDecision {
  state: TrainState;
  branch: string | null;
}

const passed = ({ head, lastRun }: OpenTrain) =>
  lastRun !== null && lastRun.status === "completed" && lastRun.conclusion === "success" && lastRun.headSha === head;

// Trains come oldest first, and only the oldest may land (#1730).
export const trainState = (trains: OpenTrain[]): TrainDecision => {
  const [oldest] = trains;
  if (!oldest) { return { state: "WAIT", branch: null }; }
  if (!passed(oldest)) { return { state: "WAIT", branch: oldest.branch }; }
  return { state: oldest.fastForward ? "LAND" : "REBUILD", branch: oldest.branch };
};
