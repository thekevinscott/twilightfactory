import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { IssueStatus } from "twilight-gh";
import { fadeColor } from "./merged-fade.js";

// One icon per state, so each reads on sight (#439).
export const ISSUE_ICONS = {
  working: "🔨",
  question: "🙋",
  conflicted: "💥",
  inReview: "🔀",
  unclaimed: "📥",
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
  // Issues an open pull request closes.
  inReview: Set<number>;
  // The red fixer's phase per red issue.
  phases: Map<number, string>;
}

export const noMarks = (): IssueMarks => ({ working: new Set(), conflicted: new Set(), inReview: new Set(), phases: new Map() });

// First match wins: an agent at work wins over a conflict it is there to fix, and a conflict over a plain open PR.
export const issueIcon = (pr: IssueStatus, { working, conflicted, inReview, phases }: IssueMarks) => {
  if (working.has(pr.number)) { return ISSUE_ICONS.working; }
  if (pr.state === "closed") { return pr.stateReason === "not_planned" ? ISSUE_ICONS.notPlanned : ISSUE_ICONS.done; }
  const phase = phases.get(pr.number);
  if (phase === "question") { return ISSUE_ICONS.question; }
  if (conflicted.has(pr.number)) { return ISSUE_ICONS.conflicted; }
  if (inReview.has(pr.number)) { return ISSUE_ICONS.inReview; }
  return ISSUE_ICONS.unclaimed;
};

// Only the red fixer reports phases. 🔨 already says an agent is at work, so `fixing` adds no text (#454).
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
    const icon = issueIcon(pr, marks);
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
