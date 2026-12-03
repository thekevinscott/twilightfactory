import { expect, test } from "vitest";
import { epicMachine, type IssueStatus } from "../src/index.js";

const issue = (number: number, state: IssueStatus["state"] = "open", subIssues?: IssueStatus[], total = subIssues?.length): IssueStatus => ({
  number,
  title: `#${number}`,
  url: `https://github.com/o/r/issues/${number}`,
  state,
  ...(subIssues ? { subIssues, progress: { done: subIssues.filter(sub => sub.state === "closed").length, total: total ?? 0 } } : {}),
});

const from = async function* from<T>(...values: T[]) {
  for (const value of values) { yield value; }
};

const collect = async <T>(states: AsyncIterable<T>) => {
  const seen: T[] = [];
  for await (const state of states) { seen.push(state); }
  return seen;
};

test("Each open epic is DONE once every sub-issue is closed, and OPEN otherwise", async () => {
  const done = issue(130, "open", [issue(131, "closed"), { ...issue(132, "closed"), stateReason: "not_planned" }]);
  const working = issue(140, "open", [issue(141, "closed"), issue(142)]);
  const paged = issue(150, "open", [issue(151, "closed")], 101);
  const [states] = await collect(epicMachine(from([done, working, paged, issue(90)])));
  expect(states).toEqual([
    { number: 130, state: "DONE" },
    { number: 140, state: "OPEN" },
    { number: 150, state: "OPEN" },
  ]);
});

test("It emits a new state for each refresh's issue list", async () => {
  const before = issue(140, "open", [issue(141)]);
  const after = issue(140, "open", [issue(141, "closed")]);
  expect(await collect(epicMachine(from([before], [after])))).toEqual([[{ number: 140, state: "OPEN" }], [{ number: 140, state: "DONE" }]]);
});
