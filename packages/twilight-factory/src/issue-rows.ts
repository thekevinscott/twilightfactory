import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { IssueStatus } from "twilight-gh";
import { fadeColor } from "./merged-fade.js";

const stateIcon = { open: "🟢", closed: "🟣" } as const;
const WORKING_ICON = "🟠";
const CONFLICT_ICON = "💥";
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

// An agent at work wins over a conflict it is there to fix.
export const issueIcon = (pr: IssueStatus, working: Set<number>, conflicted: Set<number>) => {
  if (working.has(pr.number)) { return WORKING_ICON; }
  if (pr.state === "open" && conflicted.has(pr.number)) { return CONFLICT_ICON; }
  return stateIcon[pr.state];
};

// Only the red fixer reports phases; any other agent at work is fixing.
const agentPhase = (issue: number, working: Set<number>, phases: Map<number, string>) =>
  phases.get(issue) ?? (working.has(issue) ? "fixing" : undefined);

const titleText = (pr: IssueStatus, fade: number | undefined, theme: Theme) => {
  if (fade !== undefined) { return fadeColor(pr.title, fade); }
  return pr.state === "closed" ? theme.fg("dim", pr.title) : pr.title;
};

export const issueRows = (
  all: Row[],
  expanded: Set<number>,
  working: Set<number>,
  conflicted: Set<number>,
  phases: Map<number, string>,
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
    const icon = issueIcon(pr, working, conflicted);
    const title = titleText(pr, opacity(pr.number), theme);
    const tree = pr.progress ? `${expanded.has(pr.number) ? "▾" : "▸"} ` : "";
    const progress = pr.progress ? theme.fg("dim", `  ${pr.progress.done}/${pr.progress.total}`) : "";
    const phase = agentPhase(pr.number, working, phases);
    const agent = phase === undefined ? "" : theme.fg("accent", `  ${phase}`);
    const line = ` ${number}  ${icon}  ${tree}${title}${progress}${agent}${latestNotice(notices, pr.number, theme)}`;
    return pr.number === selected ? theme.inverse(truncateToWidth(line, width, undefined, true)) : line;
  });
  return [...more, ...lines];
};
