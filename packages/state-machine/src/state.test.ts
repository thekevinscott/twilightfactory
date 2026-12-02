import { expect, test } from "vitest";
import { type Run, state } from "./state.js";

const now = new Date("2026-11-23T12:00:00Z");
const inputs = (createdAt: string) => ({
  lastRun: async (): Promise<Run> => ({ status: "completed", conclusion: "success", createdAt, headSha: "aaa" }),
  head: async () => "bbb",
  lastMeasuredRun: async () => null,
  openRedIssue: async () => false,
  passedElsewhere: async () => false,
});

test("a pass under an hour old stops, even with new commits", async () => {
  expect(await state(inputs("2026-11-23T11:00:01Z"), [], now)).toBe("STOP");
});

test("a pass exactly an hour old goes when there are new commits", async () => {
  expect(await state(inputs("2026-11-23T11:00:00Z"), [], now)).toBe("GO_MEASURED");
});

const red = (headSha: string, measured: Run | null, passedElsewhere = false) => ({
  lastRun: async (): Promise<Run> => ({ status: "completed", conclusion: "failure", createdAt: "2026-11-23T11:30:00Z", headSha }),
  head: async () => "bbb",
  lastMeasuredRun: async () => measured,
  openRedIssue: async () => false,
  passedElsewhere: async () => passedElsewhere,
});

test("a red run with no new commits files an issue", async () => {
  expect(await state(red("bbb", null), [], now)).toBe("FILE_ISSUE");
});

test("a red run whose code passed elsewhere files a flake", async () => {
  expect(await state(red("bbb", null, true), [], now)).toBe("FILE_FLAKE");
});

test("a red plain run goes plain once a fix has merged", async () => {
  expect(await state(red("aaa", null), [], now)).toBe("GO_PLAIN");
});

test("a red measured run goes measured once a fix has merged", async () => {
  const measured: Run = { status: "completed", conclusion: "timed_out", createdAt: "2026-11-23T11:30:00Z", headSha: "aaa" };
  expect(await state(red("aaa", measured), [], now)).toBe("GO_MEASURED");
});
