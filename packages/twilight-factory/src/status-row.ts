import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { isRateLimit, type Kind, type RateLimitError } from "twilight-gh";
import type { Selection } from "./pr-pane.js";
import type { FixPhase } from "./red-fixer.js";

export { halftone } from "./halftone.js";

const labels: Record<string, [dot: string, text: string]> = {
  "…": ["⚪", "checking"],
  GO_PLAIN: ["🔵", "tests due"],
  GO_MEASURED: ["🔵", "tests due"],
  // tf starts the fixer as soon as it sees the failure.
  FILE_ISSUE: ["🟠", "fixing"],
  FILE_FLAKE: ["🟠", "fixing a flake"],
  SIGN_IN: ["🟡", "sign in to GitHub"],
};

const STUCK = "🔴 stuck";

// The state machine also stops while a run is in progress or an issue for a failed run is open, so tell those apart from other stops.
// An open issue with no fixer at work means tf itself is broken.
export const flowing = (state: string, running: Kind | undefined, fixing: number[]) =>
  state === "STOP" && (running !== undefined || fixing.length === 0);

// `band` stands in for the word flowing.
export const label = (state: string, running: Kind | undefined, fixing: number[], phase: FixPhase | undefined, band: string): string => {
  if (state === "STOP" && running) { return `🟢 ${band} · tests running (${running})`; }
  if (state === "STOP" && fixing.length > 0) {
    const issues = `#${fixing.join(" #")}`;
    if (phase === "question") { return `${STUCK} · fixer gave up on ${issues} · waiting on Kevin`; }
    if (phase === undefined) { return `${STUCK} · no fixer on ${issues} · waiting for tf to start one`; }
    return `🟠 fixing ${issues}`;
  }
  if (state === "STOP") { return `🟢 ${band}`; }
  if (state.startsWith("⏸")) { return state; }
  const known = labels[state];
  if (known) { return `${known[0]} ${known[1]}`; }
  return `🔴 ${state.replace(/ - https?:\/\/\S+$/, "")}`;
};

export const pausedLine = (error: RateLimitError) => `⏸ GitHub rate limit · resets ${error.reset.toTimeString().slice(0, 5)}`;

// The pause shows once in the status, so the calls it refuses don't each warn.
export const unlessRateLimit = (handle: (error: unknown) => void) => (error: unknown) => {
  if (!isRateLimit(error)) { handle(error); }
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

