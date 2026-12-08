import { expect, test } from "vitest";
import { type OpenTrain, type Run, trainState } from "../src/index.js";

const green = (headSha: string): Run => ({ status: "completed", conclusion: "success", createdAt: "2026-12-08T10:00:00Z", headSha });

const train = (over: Partial<OpenTrain>): OpenTrain => ({ branch: "train/1", head: "t1", lastRun: green("t1"), fastForward: true, ...over });

test("It rebuilds a green train cut from an older main, and tests the rebuilt one instead of landing it", () => {
  expect(trainState([train({ fastForward: false })])).toEqual({ state: "REBUILD", branch: "train/1" });
  // The rebuilt train has a new head, so the old green run no longer counts.
  expect(trainState([train({ branch: "train/2", head: "t2", fastForward: true })])).toEqual({ state: "WAIT", branch: "train/2" });
});

test("It lands a green train that main can fast-forward to", () => {
  expect(trainState([train({})])).toEqual({ state: "LAND", branch: "train/1" });
});

test("It lands the oldest train first", () => {
  const older = train({ lastRun: null });
  const younger = train({ branch: "train/2", head: "t2", lastRun: green("t2") });
  expect(trainState([older, younger])).toEqual({ state: "WAIT", branch: "train/1" });
});

test("It waits with no open train", () => {
  expect(trainState([])).toEqual({ state: "WAIT", branch: null });
});
