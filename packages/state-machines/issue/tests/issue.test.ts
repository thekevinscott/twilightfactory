import { expect, test } from "vitest";
import { type IssueInput, issueMachine, issueState } from "../src/index.js";

const open: IssueInput = {
  issue: "open",
  labels: [],
  subIssues: { total: 0, open: 0 },
  worktree: false,
  agentState: undefined,
  autoPickup: false,
  epicClaimed: false,
  waitsOn: 0,
};

test.each<[string, Partial<IssueInput>, string]>([
  ["closed, its agent is working", { issue: "closed", worktree: true, agentState: "working" }, "STOP_AGENT"],
  ["closed, its agent is complete", { issue: "closed", worktree: true, agentState: "complete" }, "CLEANUP"],
  ["closed, its agent was stopped", { issue: "closed", worktree: true, agentState: "stopped" }, "CLEANUP"],
  ["closed, a worktree with no agent.json", { issue: "closed", worktree: true }, "CLEANUP"],
  ["closed, no worktree", { issue: "closed", labels: ["claim"] }, "WAIT"],
  ["an epic with open sub-issues", { subIssues: { total: 3, open: 1 }, labels: ["claim"] }, "WAIT"],
  ["an epic with every sub-issue closed", { subIssues: { total: 3, open: 0 } }, "CLOSE"],
  ["open, not labeled claim", { labels: ["red"] }, "WAIT"],
  ["open, labeled claim", { labels: ["red", "claim"] }, "AGENT"],
  ["open, not labeled claim, auto-pickup on", { labels: ["red"], autoPickup: true }, "AGENT"],
  ["open, labeled icebox, auto-pickup on", { labels: ["icebox"], autoPickup: true }, "WAIT"],
  ["open, labeled icebox and claim, auto-pickup on", { labels: ["icebox", "claim"], autoPickup: true }, "AGENT"],
  ["closed, no worktree, auto-pickup on", { issue: "closed", autoPickup: true }, "WAIT"],
  ["an epic with open sub-issues, auto-pickup on", { subIssues: { total: 3, open: 1 }, autoPickup: true }, "WAIT"],
  ["a sub-issue of an epic labeled claim", { epicClaimed: true }, "AGENT"],
  ["a sub-issue of an epic labeled claim, waiting on an open sibling", { epicClaimed: true, waitsOn: 1 }, "WAIT"],
  ["a sub-issue of an epic labeled claim, waiting on an open sibling, auto-pickup on", { epicClaimed: true, waitsOn: 1, autoPickup: true }, "WAIT"],
  ["a sub-issue labeled claim, waiting on an open sibling", { labels: ["claim"], waitsOn: 1 }, "AGENT"],
  ["a sub-issue of an epic not labeled claim", { waitsOn: 0 }, "WAIT"],
])("It is the state the design reaches: %s", (_, input, state) => {
  expect(issueState({ ...open, ...input })).toBe(state);
});

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
};

// Closes only once every other input has yielded, so the open state runs first.
const closing = async function* closing(): AsyncGenerator<IssueInput["issue"]> {
  yield "open";
  await new Promise(resolve => { setTimeout(resolve, 10); });
  yield "closed";
};

const collect = async <T>(states: AsyncIterable<T>) => {
  const seen: T[] = [];
  for await (const state of states) { seen.push(state); }
  return seen;
};

test("The issue machine follows its inputs: closing a claimed issue stops its agent", async () => {
  const states = issueMachine({
    issue: closing(),
    labels: from<IssueInput["labels"]>(["claim"]),
    subIssues: from(open.subIssues),
    worktree: from(true),
    agentState: from<IssueInput["agentState"]>("working"),
    autoPickup: from(false),
    epicClaimed: from(false),
    waitsOn: from(0),
  });
  expect(await collect(states)).toEqual(["AGENT", "STOP_AGENT"]);
});
