import { expect, test } from "vitest";
import { type Run, type State, mainStateMachine } from "../src/index.js";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000).toISOString();
const run = (status: string, conclusion: string, minutes: number, headSha: string): Run => ({
  status,
  conclusion,
  createdAt: minutesAgo(minutes),
  headSha,
});
const HOURS = 60;

interface Case {
  name: string;
  inputs: {
    lastRun: Run | null;
    head: string;
    openRedIssue?: boolean;
  };
  outputs: { state: State; fetched: string[] };
}

const passed2h = run("completed", "success", 2 * HOURS, "aaa");

const passed = (minutes: number, headSha = "aaa") => run("completed", "success", minutes, headSha);
const failed = (minutes: number, headSha = "aaa") => run("completed", "failure", minutes, headSha);

const cases: Case[] = [
  // No history
  {
    name: "never run",
    inputs: { lastRun: null, head: "bbb" },
    outputs: { state: "GO", fetched: ["lastRun"] },
  },

  // A run is underway
  {
    name: "a run is queued",
    inputs: { lastRun: run("queued", "", 1, "aaa"), head: "bbb" },
    outputs: { state: "STOP", fetched: ["lastRun"] },
  },
  {
    name: "a run is in progress",
    inputs: { lastRun: run("in_progress", "", 30, "aaa"), head: "bbb" },
    outputs: { state: "STOP", fetched: ["lastRun"] },
  },
  {
    name: "a run has been in progress for two hours",
    inputs: { lastRun: run("in_progress", "", 2 * HOURS, "aaa"), head: "bbb" },
    outputs: { state: "STOP", fetched: ["lastRun"] },
  },

  // Red
  {
    name: "failed 30 minutes ago, no red issue",
    inputs: { lastRun: failed(30), head: "aaa" },
    outputs: { state: "FILE_ISSUE", fetched: ["lastRun", "head", "openRedIssue"] },
  },
  {
    name: "failed two hours ago, new commits, no red issue",
    inputs: { lastRun: failed(2 * HOURS), head: "bbb" },
    outputs: { state: "GO", fetched: ["lastRun", "head"] },
  },
  {
    name: "timed out two hours ago, new commits",
    inputs: { lastRun: run("completed", "timed_out", 2 * HOURS, "aaa"), head: "bbb" },
    outputs: { state: "GO", fetched: ["lastRun", "head"] },
  },
  {
    name: "failed 30 minutes ago, red issue open",
    inputs: { lastRun: failed(30), head: "aaa", openRedIssue: true },
    outputs: { state: "STOP", fetched: ["lastRun", "head", "openRedIssue"] },
  },
  {
    name: "failed two days ago, red issue open",
    inputs: { lastRun: failed(48 * HOURS), head: "aaa", openRedIssue: true },
    outputs: { state: "STOP", fetched: ["lastRun", "head", "openRedIssue"] },
  },

  // Green again
  {
    name: "passed, red issue still open",
    inputs: { lastRun: passed(30), head: "bbb", openRedIssue: true },
    outputs: { state: "STOP", fetched: ["lastRun"] },
  },

  // Green, waiting
  {
    name: "passed 30 minutes ago, new commits",
    inputs: { lastRun: passed(30), head: "bbb" },
    outputs: { state: "STOP", fetched: ["lastRun"] },
  },
  {
    name: "passed 59 minutes ago, new commits",
    inputs: { lastRun: passed(59), head: "bbb" },
    outputs: { state: "STOP", fetched: ["lastRun"] },
  },
  {
    name: "passed two hours ago, no new commits",
    inputs: { lastRun: passed2h, head: "aaa" },
    outputs: { state: "STOP", fetched: ["lastRun", "head"] },
  },
  {
    name: "passed two days ago, no new commits",
    inputs: { lastRun: passed(48 * HOURS), head: "aaa" },
    outputs: { state: "STOP", fetched: ["lastRun", "head"] },
  },

  // Green, go
  {
    name: "passed two hours ago, new commits",
    inputs: { lastRun: passed2h, head: "bbb" },
    outputs: { state: "GO", fetched: ["lastRun", "head"] },
  },
  {
    name: "passed two days ago, new commits",
    inputs: { lastRun: passed(48 * HOURS), head: "bbb" },
    outputs: { state: "GO", fetched: ["lastRun", "head"] },
  },
];

test.for(cases)("$name is $outputs.state", async ({ inputs, outputs }) => {
  const fetched: string[] = [];
  const fetcher =
    <Value>(name: string, value: Value) =>
    async () => {
      fetched.push(name);
      return value;
    };

  const state = await mainStateMachine({
    lastRun: fetcher("lastRun", inputs.lastRun),
    head: fetcher("head", inputs.head),
    openRedIssue: fetcher("openRedIssue", inputs.openRedIssue ?? false),
  });

  expect({ state, fetched }).toEqual(outputs);
});

test.for([
  ["lastRun", passed2h],
  ["head", passed2h],
  ["openRedIssue", failed(30, "bbb")],
] as const)("a failure fetching %s is fatal", async ([failing, lastRun]) => {
  const fetch = <Value>(name: string, value: Value) => async () => {
    if (name === failing) {
      throw new Error(`could not fetch ${name}`);
    }
    return value;
  };

  await expect(
    mainStateMachine({
      lastRun: fetch("lastRun", lastRun),
      head: fetch("head", "bbb"),
      openRedIssue: fetch("openRedIssue", false),
    }),
  ).rejects.toThrow(`could not fetch ${failing}`);
});
