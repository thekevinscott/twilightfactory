import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { IssueStatus } from "twilight-gh";
import { fadeColor } from "./merged-fade.js";

// One icon per state, so each reads on sight (#439). Most rows are unclaimed, so theirs is a quiet open circle,
// drawn dim and padded to the two cells an emoji takes so titles stay in one column (#499).
export const ISSUE_ICONS = {
  working: "🟡",
  question: "🙋",
  conflicted: "⚔️",
  inReview: "📝",
  unclaimed: "○ ",
  done: "✅",
  notPlanned: "🚫",
} as const;
const SUB_INDENT = "   ";

// tf's notes about an issue or a pull request that closes it, kept for the session.
export interface Notice {
  time: Date;
  text: string;
}

export const addNotice = (notices: Map<number, Notice[]>, numbers: number[], text: string) => {
  const notice = { time: new Date(), text };
  const unique = new Set(numbers);
  for (const number of unique) { notices.set(number, [...(notices.get(number) ?? []), notice]); }
};

const latestNotice = (notices: Map<number, Notice[]>, number: number, theme: Theme) => {
  const latest = notices.get(number)?.at(-1);
  return latest ? theme.fg("dim", `  ${latest.text}`) : "";
};

// A sub-issue row carries the number of the epic it sits under.
export interface Row {
  issue: IssueStatus;
  epic?: number;
}

export const treeRows = (pulls: IssueStatus[], expanded: Set<number>): Row[] =>
  pulls.flatMap(issue => [
    { issue },
    ...(expanded.has(issue.number) ? (issue.subIssues ?? []).map(sub => ({ issue: sub, epic: issue.number })) : []),
  ]);

// Overflow drops rows from the top, so the newest open issues, next to the input box, stay in view.
export const shownRows = (all: Row[], max: number) => (all.length > max ? all.slice(-(max - 1)) : all);

// What tf knows about the issues beyond GitHub's open or closed, read on every render.
export interface IssueMarks {
  // Issues an agent works on.
  working: Set<number>;
  // Issues whose open pull request conflicts.
  conflicted: Set<number>;
  // Issues an open pull request closes, draft or not.
  inReview: Set<number>;
  // Issues a draft pull request closes that waits on Kevin's approval (#444).
  awaiting: Set<number>;
  // The red fixer's phase per red issue.
  phases: Map<number, string>;
  // Issues whose agents ran out of tries, so tf asked Kevin (#514).
  asking: Set<number>;
}

export const noMarks = (): IssueMarks => ({
  working: new Set(),
  conflicted: new Set(),
  inReview: new Set(),
  awaiting: new Set(),
  phases: new Map(),
  asking: new Set(),
});

// The issue machine (docs/state-machines/issue.md): one state per issue, derived on every render, never stored.
export type IssueState = "MERGED" | "CLOSED" | "NEEDS_KEVIN" | "WORKING" | "CONFLICTED" | "PR" | "UNCLAIMED";

// First match wins. An agent at work wins over a conflict it is there to fix, and a conflict over a plain open PR.
export const issueState = (issue: IssueStatus, { working, conflicted, inReview, awaiting, phases, asking }: IssueMarks): IssueState => {
  if (issue.state === "closed") { return issue.stateReason === "not_planned" ? "CLOSED" : "MERGED"; }
  if (phases.get(issue.number) === "question" || asking.has(issue.number) || awaiting.has(issue.number)) { return "NEEDS_KEVIN"; }
  if (working.has(issue.number)) { return "WORKING"; }
  if (conflicted.has(issue.number)) { return "CONFLICTED"; }
  if (inReview.has(issue.number)) { return "PR"; }
  return "UNCLAIMED";
};

const STATE_ICONS: Record<IssueState, string> = {
  MERGED: ISSUE_ICONS.done,
  CLOSED: ISSUE_ICONS.notPlanned,
  NEEDS_KEVIN: ISSUE_ICONS.question,
  WORKING: ISSUE_ICONS.working,
  CONFLICTED: ISSUE_ICONS.conflicted,
  PR: ISSUE_ICONS.inReview,
  UNCLAIMED: ISSUE_ICONS.unclaimed,
};

export const stateIcon = (issue: IssueStatus, marks: IssueMarks) => STATE_ICONS[issueState(issue, marks)];

export const issueIcon = (issue: IssueStatus, marks: IssueMarks, theme: Theme) => {
  const state = issueState(issue, marks);
  return state === "UNCLAIMED" ? theme.fg("dim", STATE_ICONS[state]) : STATE_ICONS[state];
};

// Only the red fixer reports phases. 🟡 already says an agent is at work, so `fixing` adds no text (#454).
const agentPhase = (issue: number, { phases }: IssueMarks) => {
  const phase = phases.get(issue);
  return phase === "fixing" ? undefined : phase;
};

const titleText = (pr: IssueStatus, fade: number | undefined, theme: Theme) => {
  if (fade !== undefined) { return fadeColor(pr.title, fade); }
  return pr.state === "closed" ? theme.fg("dim", pr.title) : pr.title;
};

export const issueRows = (
  all: Row[],
  expanded: Set<number>,
  marks: IssueMarks,
  opacity: (issue: number) => number | undefined,
  theme: Theme,
  max: number,
  selected: unknown,
  width: number,
  notices: Map<number, Notice[]> = new Map(),
): string[] => {
  const numberWidth = Math.max(...all.map(({ issue, epic }) => `#${issue.number}`.length + (epic === undefined ? 0 : SUB_INDENT.length)));
  const shown = shownRows(all, max);
  const more = shown.length < all.length ? [theme.fg("dim", ` +${all.length - shown.length} more`)] : [];
  const lines = shown.map(({ issue: pr, epic }) => {
    const indent = epic === undefined ? "" : SUB_INDENT;
    const number = theme.fg("dim", `${indent}#${pr.number}`.padEnd(numberWidth));
    const icon = issueIcon(pr, marks, theme);
    const title = titleText(pr, opacity(pr.number), theme);
    const tree = pr.progress ? `${expanded.has(pr.number) ? "▾" : "▸"} ` : "";
    const progress = pr.progress ? theme.fg("dim", `  ${pr.progress.done}/${pr.progress.total}`) : "";
    const phase = agentPhase(pr.number, marks);
    const agent = phase === undefined ? "" : theme.fg("accent", `  ${phase}`);
    const line = ` ${number}  ${icon}  ${tree}${title}${progress}${agent}${latestNotice(notices, pr.number, theme)}`;
    return pr.number === selected ? theme.inverse(truncateToWidth(line, width, undefined, true)) : line;
  });
  return [...more, ...lines];
};
