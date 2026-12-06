import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { type IssueMarks, issueState, STATE_ICONS } from "./issue-marks.js";
import { fadeColor } from "./merged-fade.js";
import type { IssueStatus } from "./pane-issues.js";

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
