import { expect, test } from "vitest";
import { type Run, type SystemInput, systemMachine, systemState } from "../src/index.js";

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-12-03T12:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

const green: Run = { status: "completed", conclusion: "success", createdAt: ago(2 * HOUR), headSha: "a" };

const base: SystemInput = { lastRun: green, head: "b", redIssueOpen: false, fixPassed: false, testsDue: true, train: false };

test.each<[string, Partial<SystemInput>, string]>([
  ["no run yet", { lastRun: null }, "GO"],
  ["the last run is in progress", { lastRun: { ...green, status: "in_progress", conclusion: "" } }, "STOP"],
  ["the last run is queued", { lastRun: { ...green, status: "queued", conclusion: "" } }, "STOP"],
  ["the last run failed and a red issue is open", { lastRun: { ...green, conclusion: "failure" }, head: "a", redIssueOpen: true }, "STOP"],
  ["the last run failed and no red issue is open", { lastRun: { ...green, conclusion: "failure" }, head: "a" }, "FILE_ISSUE"],
  ["the last run timed out, which GitHub reports as cancelled", { lastRun: { ...green, conclusion: "cancelled" }, head: "a" }, "FILE_ISSUE"],
  ["the last run ended any way but success", { lastRun: { ...green, conclusion: "startup_failure" }, head: "a" }, "FILE_ISSUE"],
  ["a failed run with new commits on main tests them", { lastRun: { ...green, conclusion: "failure" } }, "GO"],
  ["a failed run with new commits tests them even with a red issue open", { lastRun: { ...green, conclusion: "failure" }, redIssueOpen: true }, "GO"],
  ["a fresh failed run with new commits tests them", { lastRun: { ...green, conclusion: "failure", createdAt: ago(1) } }, "GO"],
  ["a failed run whose new head is the latest fix's green code counts as green", { lastRun: { ...green, conclusion: "failure" }, fixPassed: true }, "STOP"],
  ["a failed run with no new commits files its issue even if the fix passed", { lastRun: { ...green, conclusion: "failure" }, head: "a", fixPassed: true }, "FILE_ISSUE"],
  ["a green run when tests are not due", { testsDue: false }, "STOP"],
  ["a green run when tests are due with no new commits", { head: "a" }, "STOP"],
  ["a green run when tests are due with new commits", {}, "GO"],
  ["tests due with a last run 10 minutes old", { lastRun: { ...green, createdAt: ago(10 * 60 * 1000) } }, "GO"],
  ["a failed run with new commits tests them when tests are not due", { lastRun: { ...green, conclusion: "failure" }, testsDue: false }, "GO"],
  // #1736: under trains a failed run blocks only its own train, and bisection finds the culprit.
  ["a failed train run files no issue", { lastRun: { ...green, conclusion: "failure" }, head: "a", train: true }, "STOP"],
  ["a timed-out train run files no issue", { lastRun: { ...green, conclusion: "cancelled" }, head: "a", train: true }, "STOP"],
])("It follows the design: %s", (_, input, state) => {
  expect(systemState({ ...base, ...input })).toBe(state);
});

const once = async function* once<T>(value: T) {
  yield value;
};

// Each value after a timer, so the `once` inputs are all in before lastRun changes.
const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await new Promise(resolve => { setTimeout(resolve, 0); });
    yield value;
  }
};

test("It is a machine over async inputs", async () => {
  const seen: string[] = [];
  const states = systemMachine({
    lastRun: from<Run | null>(green, { ...green, conclusion: "failure", headSha: "b" }),
    head: once("b"),
    redIssueOpen: once(false),
    fixPassed: once(false),
    testsDue: once(true),
    train: once(false),
  });
  for await (const state of states) { seen.push(state); }
  expect(seen).toEqual(["GO", "FILE_ISSUE"]);
});
