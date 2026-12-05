import { expect, test } from "vitest";
import { type AgentInput, type AgentState, agentMachine, agentState } from "../src/index.js";

const seen = "2026-12-01T10:00:00Z";

const complete: AgentInput = {
  stateFile: { state: "complete", tries: 1, pid: 42, seen },
  alive: false,
  otherAgentWorking: false,
  labels: [],
  lastChange: seen,
  hasCommits: false,
  delivered: false,
};

test.each<[string, Partial<AgentInput>, AgentState]>([
  ["no worktree or state file", { stateFile: undefined }, "CREATE_WORKTREE"],
  ["not started", { stateFile: { state: "not-started", tries: 0 } }, "START_AGENT"],
  ["working, agent alive", { stateFile: { state: "working", tries: 1, pid: 42, seen }, alive: true }, "WAIT"],
  ["working, agent dead", { stateFile: { state: "working", tries: 3, pid: 42, seen }, alive: false }, "START_AGENT"],
  ["complete, target changed since seen", { lastChange: "2026-12-01T11:00:00Z", hasCommits: true, delivered: true }, "START_AGENT"],
  ["complete, no commits, labeled complete", { labels: ["bug", "complete"] }, "WAIT"],
  ["complete, no commits, not labeled complete", { labels: ["bug"] }, "COMMENT"],
  ["complete, commits, not delivered", { hasCommits: true }, "DELIVER"],
  ["complete, commits, delivered", { hasCommits: true, delivered: true }, "WAIT"],
  ["complete, no change on the target at all", { lastChange: undefined, hasCommits: true, delivered: true }, "WAIT"],
  ["not started, another agent working in the worktree", { stateFile: { state: "not-started", tries: 0 }, otherAgentWorking: true }, "WAIT"],
  ["working, agent dead, another agent working in the worktree", { stateFile: { state: "working", tries: 3, pid: 42, seen }, alive: false, otherAgentWorking: true }, "WAIT"],
  ["complete, target changed, another agent working in the worktree", { lastChange: "2026-12-01T11:00:00Z", otherAgentWorking: true }, "WAIT"],
  ["complete, commits not delivered, another agent working in the worktree", { hasCommits: true, otherAgentWorking: true }, "WAIT"],
])("The agent machine decides: %s", (_, input, state) => {
  expect(agentState({ ...complete, ...input })).toBe(state);
});

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
};

test("The agent machine follows its inputs: the agent dying starts it again", async () => {
  const states = agentMachine({
    stateFile: from<AgentInput["stateFile"]>({ state: "working", tries: 1, pid: 42, seen }),
    alive: (async function* alive() {
      yield true;
      await new Promise(resolve => { setTimeout(resolve, 0); });
      yield false;
    })(),
    otherAgentWorking: from(false),
    labels: from<readonly string[]>([]),
    lastChange: from<string | undefined>(seen),
    hasCommits: from(false),
    delivered: from(false),
  });
  const emitted: AgentState[] = [];
  for await (const state of states) { emitted.push(state); }
  expect(emitted).toEqual(["WAIT", "START_AGENT"]);
});
