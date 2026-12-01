import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Selection } from "./pr-pane.js";

export interface ReviewBar {
  text: string;
  full: boolean;
}

// The highlighted row alone did not show that Up had taken the keys.
export const rule = (width: number, theme: Theme, focused: boolean) =>
  focused
    ? theme.fg("accent", "── ↑↓ move · Enter open · Esc back ".padEnd(width, "─"))
    : theme.fg("borderMuted", "─".repeat(width));

// The review bar is centered in the row, or pushed right of a long status. The release button sits at the right end.
export const statusRow = (
  status: string,
  bar: ReviewBar | undefined,
  releaseDue: boolean,
  theme: Theme,
  highlight: Selection | undefined,
  width: number,
) => {
  const left = highlight === "status" ? theme.inverse(status) : status;
  let line = left;
  if (bar) {
    const colored = theme.fg(bar.full ? "error" : "warning", bar.text);
    const shown = highlight === "review" ? theme.inverse(colored) : colored;
    const start = Math.max(visibleWidth(status) + 2, Math.floor((width - visibleWidth(bar.text)) / 2));
    line = `${left}${" ".repeat(start - visibleWidth(status))}${shown}`;
  }
  const button = releaseDue ? theme.bold(theme.fg("warning", "release due")) : theme.fg("dim", "release");
  const right = `${highlight === "release" ? theme.inverse(button) : button} `;
  const head = truncateToWidth(line, Math.max(0, width - visibleWidth(right) - 1));
  return `${head}${" ".repeat(Math.max(1, width - visibleWidth(head) - visibleWidth(right)))}${right}`;
};

