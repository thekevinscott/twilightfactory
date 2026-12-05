import { expect, test } from "vitest";
import { type PullRequestInput, pullRequestMachine, pullRequestState } from "../src/index.js";

const quiet: PullRequestInput = { agentWorking: false, autoMerge: true, conflicted: false, newComments: false, ownTestsFailed: false };

test.each<[string, Partial<PullRequestInput>, string]>([
  ["auto-merge is off", { autoMerge: false }, "SET_TO_AUTOMERGE"],
  ["auto-merge is off, even with a conflict and new comments", { autoMerge: false, conflicted: true, newComments: true }, "SET_TO_AUTOMERGE"],
  ["it has merge conflicts", { conflicted: true }, "AGENT"],
  ["it has new comments since tf last acted on it", { newComments: true }, "AGENT"],
  ["it is labeled run-ci and its newest own tests run on its head failed", { ownTestsFailed: true }, "AGENT"],
  ["auto-merge is on, no conflict, no new comments, no failed own tests run", {}, "WAIT"],
  ["an agent is working and auto-merge is on", { agentWorking: true }, "DISABLE_AUTOMERGE"],
  ["an agent is working and auto-merge is on, even with a conflict and new comments", { agentWorking: true, conflicted: true, newComments: true }, "DISABLE_AUTOMERGE"],
  ["an agent is working and auto-merge is off", { agentWorking: true, autoMerge: false }, "AGENT"],
])("The pull request machine: %s", (_, input, state) => {
  expect(pullRequestState({ ...quiet, ...input })).toBe(state);
});

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
};

const collect = async <T>(states: AsyncIterable<T>) => {
  const seen: T[] = [];
  for await (const state of states) { seen.push(state); }
  return seen;
};

test("The pull request machine follows its inputs: a new comment enters the agent machine", async () => {
  const machine = pullRequestMachine({ agentWorking: from(false), autoMerge: from(true), conflicted: from(false), newComments: from(false, true), ownTestsFailed: from(false) });
  expect(await collect(machine)).toEqual(["WAIT", "AGENT"]);
});

test("The pull request machine follows its inputs: auto-merge goes off while an agent works and back on after", async () => {
  const machine = pullRequestMachine({ autoMerge: from(true), conflicted: from(false), newComments: from(false), ownTestsFailed: from(false), agentWorking: from(false, true, false) });
  expect(await collect(machine)).toEqual(["WAIT", "DISABLE_AUTOMERGE", "WAIT"]);
});
