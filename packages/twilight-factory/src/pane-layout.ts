import type { Component, TUI } from "@earendil-works/pi-tui";

// Pi's input box (3) and Pi's default footer (2), which came back when tf dropped its own.
const CHROME_ROWS = 5;
// Issues take rows before chat, down to this: the input line plus a few lines of the latest reply.
const CHAT_FLOOR_ROWS = 5;
// On a short terminal the pane shrinks to this, rule included, before chat does.
const MIN_PANE_ROWS = 4;

export const fitPane = (wanted: number, terminalRows: number) =>
  Math.max(MIN_PANE_ROWS, Math.min(wanted, terminalRows - CHROME_ROWS - CHAT_FLOOR_ROWS));

// Pi's TUI has getFocusedComponent; the TUI interface leaves it out.
export const focusedComponent = (ui: TUI) =>
  (ui as TUI & { getFocusedComponent?: () => Component | null }).getFocusedComponent?.() ?? null;
