import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Kind } from "twilight-gh";
import type { Selection } from "./pr-pane.js";

const labels: Record<string, [dot: string, text: string]> = {
  "…": ["⚪", "checking"],
  GO: ["🔵", "tests due"],
  // tf files the red issue, whose agent fixes main.
  FILE_ISSUE: ["🟠", "fixing"],
  SIGN_IN: ["🟡", "sign in to GitHub"],
};

const STUCK = "🔴 stuck";

// "question" once tf asked Kevin on the red issue.
export type FixPhase = "fixing" | "question";

// A run in progress: when it started, and the last green run's duration in seconds.
export interface RunTiming {
  started?: string;
  typical?: number;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

// Elapsed against the last green run's duration, as the mod's status row shows it (#1023).
const elapsed = ({ started, typical }: RunTiming = {}) => {
  const seconds = (Date.now() - Date.parse(started ?? "")) / 1000;
  if (!(seconds >= 0)) { return ""; }
  return typical && seconds < typical ? ` · ${clock(seconds)} / ~${clock(typical)}` : ` · ${clock(seconds)}`;
};

export const label = (state: string, running: Kind | undefined, fixing: number[], phase: FixPhase | undefined, timing?: RunTiming): string => {
  if (state === "STOP" && running) { return `🟢 tests running (${running})${elapsed(timing)}`; }
  if (state === "STOP" && fixing.length > 0) {
    const issues = `#${fixing.join(" #")}`;
    if (phase === "question") { return `${STUCK} · fixer gave up on ${issues} · waiting on Kevin`; }
    return `🟠 fixing ${issues}`;
  }
  if (state === "STOP") { return "🟢"; }
  if (state.startsWith("⏸")) { return state; }
  const known = labels[state];
  if (known) { return `${known[0]} ${known[1]}`; }
  return `🔴 ${state.replace(/ - https?:\/\/\S+$/, "")}`;
};

export const loud = (text: string, theme: Theme) => (text.startsWith(STUCK) ? theme.bold(theme.fg("error", text)) : text);

export interface ReviewBar {
  text: string;
  full: boolean;
}

// The highlighted row alone did not show that Up had taken the keys.
export const rule = (width: number, theme: Theme, focused: boolean, onIssue: boolean) =>
  focused
    ? theme.fg("accent", `── ↑↓ move · Enter open · Esc back ${onIssue ? "· a agent " : ""}`.padEnd(width, "─"))
    : theme.fg("borderMuted", "─".repeat(width));

// The agent attached to the status sits right of it. The review bar is centered in the row, or pushed right of a long status. The release button sits at the right end.
export const statusRow = (
  status: string,
  agent: string | undefined,
  bar: ReviewBar | undefined,
  releaseDue: boolean,
  theme: Theme,
  highlight: Selection | undefined,
  width: number,
) => {
  const agentCell = agent === undefined ? "" : `  ${highlight === "agent" ? theme.inverse(agent) : agent}`;
  const left = `${highlight === "status" ? theme.inverse(status) : status}${agentCell}`;
  let line = left;
  if (bar) {
    const colored = theme.fg(bar.full ? "error" : "warning", bar.text);
    const shown = highlight === "review" ? theme.inverse(colored) : colored;
    const start = Math.max(visibleWidth(left) + 2, Math.floor((width - visibleWidth(bar.text)) / 2));
    line = `${left}${" ".repeat(start - visibleWidth(left))}${shown}`;
  }
  const button = releaseDue ? theme.bold(theme.fg("warning", "release due")) : theme.fg("dim", "release");
  const right = `${highlight === "release" ? theme.inverse(button) : button} `;
  const head = truncateToWidth(line, Math.max(0, width - visibleWidth(right) - 1));
  return `${head}${" ".repeat(Math.max(1, width - visibleWidth(head) - visibleWidth(right)))}${right}`;
};

