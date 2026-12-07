import type { IssueStatus } from "./pane-issues.js";

// One icon per state, so each reads on sight (#439). Most rows are unclaimed, so theirs is a quiet filled circle,
// drawn dim and padded to the two cells an emoji takes so titles stay in one column (#499).
export const ISSUE_ICONS = {
  working: "🟡",
  question: "🙋",
  conflicted: "🩹",
  inReview: "🏷️",
  testing: "⏳",
  testsFailed: "❌",
  merging: "🚀",
  delivering: "📦",
  unclaimed: "● ",
  done: "✅",
  notPlanned: "🚫",
} as const;

// What tf knows about the issues beyond GitHub's open or closed, read on every render.
export interface IssueMarks {
  // Issues an agent works on.
  working: Set<number>;
  // Issues whose open pull request conflicts.
  conflicted: Set<number>;
  // Issues whose open pull request GitHub keeps blocked with auto-merge on and its required checks passing (#1274).
  stuck: Set<number>;
  // Issues an open pull request closes, draft or not.
  inReview: Set<number>;
  // Issues whose agent finished with commits that tf has not opened a pull request for yet (#1316).
  delivering: Set<number>;
  // The red fixer's phase per red issue.
  phases: Map<number, string>;
  // Issues whose agents ran out of tries, so tf asked Kevin (#514).
  asking: Set<number>;
  // How the own tests.yml run went on the head of a run-ci pull request that closes the issue (#891).
  ci: Map<number, FixCi>;
}

export type FixCi = "running" | "failed" | "passed";

export const noMarks = (): IssueMarks => ({
  working: new Set(),
  conflicted: new Set(),
  stuck: new Set(),
  inReview: new Set(),
  delivering: new Set(),
  phases: new Map(),
  asking: new Set(),
  ci: new Map(),
});

type RowState = "MERGED" | "CLOSED" | "NEEDS_KEVIN" | "WORKING" | "CONFLICTED" | "STUCK" | "TESTING" | "TESTS_FAILED" | "MERGING" | "PR" | "DELIVERING" | "UNCLAIMED";

const CI_STATES: Record<FixCi, RowState> = { running: "TESTING", failed: "TESTS_FAILED", passed: "MERGING" };

// One state per row, derived on every render, never stored. First match wins: an agent at work wins over a conflict it
// is there to fix, and a conflict over a plain open PR.
export const issueState = (issue: IssueStatus, { working, conflicted, stuck, inReview, delivering, phases, asking, ci }: IssueMarks): RowState => {
  if (issue.state !== "open") { return issue.stateReason === "not_planned" ? "CLOSED" : "MERGED"; }
  const { number } = issue;
  if (phases.get(number) === "question" || asking.has(number)) { return "NEEDS_KEVIN"; }
  if (working.has(number)) { return "WORKING"; }
  if (conflicted.has(number)) { return "CONFLICTED"; }
  if (stuck.has(number)) { return "STUCK"; }
  const fix = ci.get(number);
  if (fix) { return CI_STATES[fix]; }
  if (inReview.has(number)) { return "PR"; }
  if (delivering.has(number)) { return "DELIVERING"; }
  return "UNCLAIMED";
};

export const STATE_ICONS: Record<RowState, string> = {
  MERGED: ISSUE_ICONS.done,
  CLOSED: ISSUE_ICONS.notPlanned,
  NEEDS_KEVIN: ISSUE_ICONS.question,
  WORKING: ISSUE_ICONS.working,
  CONFLICTED: ISSUE_ICONS.conflicted,
  // The pull request's cell says stuck; the row keeps the open pull request's icon.
  STUCK: ISSUE_ICONS.inReview,
  TESTING: ISSUE_ICONS.testing,
  TESTS_FAILED: ISSUE_ICONS.testsFailed,
  MERGING: ISSUE_ICONS.merging,
  PR: ISSUE_ICONS.inReview,
  DELIVERING: ISSUE_ICONS.delivering,
  UNCLAIMED: ISSUE_ICONS.unclaimed,
};

export const stateIcon = (issue: IssueStatus, marks: IssueMarks) => STATE_ICONS[issueState(issue, marks)];
