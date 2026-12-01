import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { IssueStatus } from "twilight-gh";

const stateIcon = { open: "🟢", closed: "🟣" } as const;
const WORKING_ICON = "🟠";
const CONFLICT_ICON = "💥";
const SUB_INDENT = "   ";

// tf's notes about an issue or a pull request that closes it, kept for the session.
export interface Notice {
  time: Date;
  text: string;
}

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

// An agent at work wins over a conflict it is there to fix.
export const issueIcon = (pr: IssueStatus, working: Set<number>, conflicted: Set<number>) => {
  if (working.has(pr.number)) { return WORKING_ICON; }
  if (pr.state === "open" && conflicted.has(pr.number)) { return CONFLICT_ICON; }
  return stateIcon[pr.state];
};

export const issueRows = (
  all: Row[],
  expanded: Set<number>,
  working: Set<number>,
  conflicted: Set<number>,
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
    const icon = issueIcon(pr, working, conflicted);
    const title = pr.state === "closed" ? theme.fg("dim", pr.title) : pr.title;
    const tree = pr.progress ? `${expanded.has(pr.number) ? "▾" : "▸"} ` : "";
    const progress = pr.progress ? theme.fg("dim", `  ${pr.progress.done}/${pr.progress.total}`) : "";
    const latest = notices.get(pr.number)?.at(-1);
    const notice = latest ? theme.fg("dim", `  ${latest.text}`) : "";
    const line = ` ${number}  ${icon}  ${tree}${title}${progress}${notice}`;
    return pr.number === selected ? theme.inverse(truncateToWidth(line, width, undefined, true)) : line;
  });
  return [...more, ...lines];
};
