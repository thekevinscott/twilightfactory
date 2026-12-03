import { expect, test } from "vitest";
import { type Run, state } from "./state.js";

const now = new Date("2026-11-23T12:00:00Z");
const inputs = (createdAt: string) => ({
  lastRun: async (): Promise<Run> => ({ status: "completed", conclusion: "success", createdAt, headSha: "aaa" }),
  head: async () => "bbb",
  openRedIssue: async () => false,
});

test("a pass under an hour old stops, even with new commits", async () => {
  expect(await state(inputs("2026-11-23T11:00:01Z"), [], now)).toBe("STOP");
});

test("a pass exactly an hour old goes when there are new commits", async () => {
  expect(await state(inputs("2026-11-23T11:00:00Z"), [], now)).toBe("GO");
});

const red = (headSha: string, conclusion = "failure") => ({
  lastRun: async (): Promise<Run> => ({ status: "completed", conclusion, createdAt: "2026-11-23T11:30:00Z", headSha }),
  head: async () => "bbb",
  openRedIssue: async () => false,
});

test("a red run with no new commits files an issue", async () => {
  expect(await state(red("bbb"), [], now)).toBe("FILE_ISSUE");
});

test("a red run goes once a fix has merged", async () => {
  expect(await state(red("aaa"), [], now)).toBe("GO");
});

test("a timed-out run goes once a fix has merged", async () => {
  expect(await state(red("aaa", "timed_out"), [], now)).toBe("GO");
});
