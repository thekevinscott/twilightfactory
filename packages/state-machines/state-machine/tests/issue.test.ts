import { expect, test } from "vitest";
import { type IssueInput, issueMachine, issueState } from "../src/index.js";

const open: IssueInput = {
  issue: "open",
  fixerPhase: undefined,
  agentsAsking: false,
  awaitingApproval: false,
  agent: false,
  conflicted: false,
  pullRequest: false,
};

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
};

test.each<[string, Partial<IssueInput>, string]>([
  ["closed as completed", { issue: "completed", agent: true, pullRequest: true }, "MERGED"],
  ["closed as not planned", { issue: "not_planned", agentsAsking: true }, "CLOSED"],
  ["the fixer asked Kevin", { fixerPhase: "question", agent: true }, "NEEDS_KEVIN"],
  ["its agents ran out of tries", { agentsAsking: true, conflicted: true }, "NEEDS_KEVIN"],
  ["a draft waits on Kevin's approval", { awaitingApproval: true, pullRequest: true }, "NEEDS_KEVIN"],
  ["an agent works on a conflicted PR", { agent: true, conflicted: true, pullRequest: true }, "WORKING"],
  ["the fixer is fixing", { fixerPhase: "fixing", agent: true }, "WORKING"],
  ["its open PR conflicts", { conflicted: true, pullRequest: true }, "CONFLICTED"],
  ["an open PR closes it", { pullRequest: true }, "PR"],
  ["open, no agent, no PR", {}, "UNCLAIMED"],
])("It is the first state that matches: %s", (_, input, state) => {
  expect(issueState({ ...open, ...input })).toBe(state);
});

const single = (input: IssueInput) => ({
  issue: from(input.issue),
  fixerPhase: from(input.fixerPhase),
  agentsAsking: from(input.agentsAsking),
  awaitingApproval: from(input.awaitingApproval),
  agent: from(input.agent),
  conflicted: from(input.conflicted),
  pullRequest: from(input.pullRequest),
});

const collect = async <T>(states: AsyncIterable<T>) => {
  const seen: T[] = [];
  for await (const state of states) { seen.push(state); }
  return seen;
};

test("The issue machine emits the state of its inputs", async () => {
  expect(await collect(issueMachine(single({ ...open, pullRequest: true })))).toEqual(["PR"]);
});

test("The issue machine follows its inputs: the PR merging makes it MERGED", async () => {
  const states = issueMachine({
    ...single({ ...open, agent: true, pullRequest: true }),
    issue: from<IssueInput["issue"]>("open", "completed"),
    agent: from(true, false),
  });
  expect((await collect(states)).at(-1)).toBe("MERGED");
});
