import { expect, test } from "vitest";
import { trainFor } from "../../../../packages/twilight-factory/src/train.ts";

test("A new pull request goes into a new train cut from main when the train's head failed its tests run", () => {
  expect(trainFor(12, [{ name: "train/1", failed: true, pullRequests: [10, 11] }])).toEqual({ train: "train/2", cut: true });
});

test("A pull request already in a failed train stays in it", () => {
  expect(trainFor(11, [{ name: "train/1", failed: true, pullRequests: [10, 11] }])).toEqual({ train: "train/1", cut: false });
});

test("A new pull request joins the train whose head has not failed", () => {
  const trains = [
    { name: "train/1", failed: true, pullRequests: [10] },
    { name: "train/2", failed: false, pullRequests: [11] },
  ];
  expect(trainFor(12, trains)).toEqual({ train: "train/2", cut: false });
});

test("The first pull request cuts train/1 from main", () => {
  expect(trainFor(12, [])).toEqual({ train: "train/1", cut: true });
});
