import { expect, test } from "vitest";
import { type AgentInput, type AgentState, agentMachine, agentState } from "../src/index.js";

const seen = "2026-12-01T10:00:00Z";

const complete: AgentInput = {
  stateFile: { state: "complete", tries: 1, pid: 42, seen },
  alive: false,
  lastChange: seen,
  hasCommits: false,
  delivered: false,
  stalled: false,
};

test.each<[string, Partial<AgentInput>, AgentState]>([
  ["no worktree or state file", { stateFile: undefined }, "CREATE_WORKTREE"],
  ["not started", { stateFile: { state: "not-started", tries: 0 } }, "START_AGENT"],
  ["working, agent alive", { stateFile: { state: "working", tries: 1, pid: 42, seen }, alive: true }, "WAIT"],
  ["working, agent dead", { stateFile: { state: "working", tries: 3, pid: 42, seen }, alive: false }, "START_AGENT"],
  ["complete, target changed since seen", { lastChange: "2026-12-01T11:00:00Z", hasCommits: true, delivered: true }, "START_AGENT"],
  ["complete, no commits, its comment posted", { stateFile: { state: "complete", tries: 1, seen, finished: true } }, "WAIT"],
  ["complete, no commits, its comment not posted", {}, "COMMENT"],
  ["complete, its comment posted, target changed since seen", { stateFile: { state: "complete", tries: 1, seen, finished: true }, lastChange: "2026-12-01T11:00:00Z" }, "START_AGENT"],
  ["complete, commits, not delivered", { hasCommits: true }, "DELIVER"],
  ["complete, commits, delivered", { hasCommits: true, delivered: true }, "WAIT"],
  ["complete, commits not delivered, target changed since seen", { lastChange: "2026-12-01T11:00:00Z", hasCommits: true }, "DELIVER"],
  ["complete, no change on the target at all", { lastChange: undefined, hasCommits: true, delivered: true }, "WAIT"],
  ["complete, its comment posted, stalled on a failing main", { stateFile: { state: "complete", tries: 1, seen, finished: true }, stalled: true }, "START_AGENT"],
  ["complete, commits delivered, stalled on a failing main", { hasCommits: true, delivered: true, stalled: true }, "START_AGENT"],
  ["complete, commits not delivered, stalled on a failing main", { hasCommits: true, stalled: true }, "DELIVER"],
  ["complete, no commits, its comment not posted, stalled on a failing main", { stalled: true }, "COMMENT"],
  ["working, agent alive, stalled on a failing main", { stateFile: { state: "working", tries: 1, pid: 42, seen }, alive: true, stalled: true }, "WAIT"],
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
    lastChange: from<string | undefined>(seen),
    hasCommits: from(false),
    delivered: from(false),
    stalled: from(false),
  });
  const emitted: AgentState[] = [];
  for await (const state of states) { emitted.push(state); }
  expect(emitted).toEqual(["WAIT", "START_AGENT"]);
});
