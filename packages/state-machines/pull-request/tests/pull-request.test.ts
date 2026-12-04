import { expect, test } from "vitest";
import { type PullRequestInput, pullRequestMachine, pullRequestState } from "../src/index.js";

const quiet: PullRequestInput = { merged: false, unpushed: false, agentWorking: false, autoMerge: true, conflicted: false, newComments: false };

test.each<[string, Partial<PullRequestInput>, string]>([
  ["auto-merge is off", { autoMerge: false }, "SET_TO_AUTOMERGE"],
  ["auto-merge is off, even with a conflict and new comments", { autoMerge: false, conflicted: true, newComments: true }, "SET_TO_AUTOMERGE"],
  ["it has merge conflicts", { conflicted: true }, "AGENT"],
  ["it has new comments since tf last acted on it", { newComments: true }, "AGENT"],
  ["auto-merge is on, no conflict, no new comments", {}, "WAIT"],
  ["merged, its worktree has unpushed changes and no agent working", { merged: true, unpushed: true }, "FOLLOW_UP"],
  ["merged, its worktree has unpushed changes and an agent still working", { merged: true, unpushed: true, agentWorking: true }, "WAIT"],
  ["merged, nothing unpushed", { merged: true, autoMerge: false, conflicted: true, newComments: true }, "WAIT"],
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
  const machine = pullRequestMachine({ merged: from(false), unpushed: from(false), agentWorking: from(false), autoMerge: from(true), conflicted: from(false), newComments: from(false, true) });
  expect(await collect(machine)).toEqual(["WAIT", "AGENT"]);
});

// Stops working only once every other input has yielded, so the working state runs first.
const finishing = async function* finishing() {
  yield true;
  await new Promise(resolve => { setTimeout(resolve, 10); });
  yield false;
};

test("The pull request machine follows its inputs: a merged PR's agent finishing with unpushed changes opens a follow-up", async () => {
  const machine = pullRequestMachine({
    merged: from(true),
    unpushed: from(true),
    agentWorking: finishing(),
    autoMerge: from(true),
    conflicted: from(false),
    newComments: from(false),
  });
  expect(await collect(machine)).toEqual(["WAIT", "FOLLOW_UP"]);
});
