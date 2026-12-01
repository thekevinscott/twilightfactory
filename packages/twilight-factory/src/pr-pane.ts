import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Key,
  matchesKey,
  type OverlayHandle,
  type TUI,
  type TuiMouseEvent,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { IssueStatus, Kind } from "twilight-gh";
import { type ReviewBar, statusRow } from "./status-row.js";

// Chat keeps this many rows (about three turns); the pane gets what is left above it.
const CONVERSATION_ROWS = 20;
// Pi's input box (3) and Pi's default footer (2), which came back when tf dropped its own.
const CHROME_ROWS = 5;
// On a short terminal the pane shrinks to this, rule included, before chat does.
const MIN_PANE_ROWS = 4;

// Dragging the pane taller stops here.
const MIN_CONVERSATION_ROWS = 5;

const paneRows = (terminalRows: number) => Math.max(MIN_PANE_ROWS, terminalRows - CONVERSATION_ROWS - CHROME_ROWS);
const fitPane = (wanted: number, terminalRows: number) =>
  Math.max(MIN_PANE_ROWS, Math.min(wanted, terminalRows - CHROME_ROWS - MIN_CONVERSATION_ROWS));

const stateIcon = { open: "🟢", closed: "🟣" } as const;
const WORKING_ICON = "🟠";

// Pi's TUI has getFocusedComponent; the TUI interface leaves it out.
const focusedComponent = (ui: TUI) =>
  (ui as TUI & { getFocusedComponent?: () => Component | null }).getFocusedComponent?.() ?? null;
const labels: Record<string, [dot: string, text: string]> = {
  "…": ["⚪", "checking"],
  STOP: ["⚪", "waiting"],
  GO_PLAIN: ["🔵", "tests due"],
  GO_MEASURED: ["🔵", "tests due"],
  FILE_ISSUE: ["🔴", "red"],
  SIGN_IN: ["🟡", "sign in to GitHub"],
};

// The state machine also stops while a run is in progress or a red issue is open, so tell those apart from other stops.
const label = (state: string, running: Kind | undefined, fixing: number[]): string => {
  if (state === "STOP" && running) { return `🟡 tests running (${running})`; }
  if (state === "STOP" && fixing.length > 0) { return `🔴 red · fixing #${fixing.join(" #")}`; }
  const known = labels[state];
  if (known) { return `${known[0]} ${known[1]}`; }
  return `🔴 ${state.replace(/ - https?:\/\/\S+$/, "")}`;
};

// Overflow drops rows from the top, so the newest open issues, next to the input box, stay in view.
const shownPulls = (pulls: IssueStatus[], max: number) => (pulls.length > max ? pulls.slice(-(max - 1)) : pulls);

// The highlighted row alone did not show that Up had taken the keys.
const rule = (width: number, theme: Theme, focused: boolean) =>
  focused
    ? theme.fg("accent", "── ↑↓ move · Enter open · Esc back ".padEnd(width, "─"))
    : theme.fg("borderMuted", "─".repeat(width));

export type Selection = number | "status" | "review" | "release";

const onStatusRow = (s: Selection | undefined): s is "status" | "review" | "release" => s === "status" || s === "review" || s === "release";

const rows = (
  pulls: IssueStatus[],
  working: Set<number>,
  theme: Theme,
  max: number,
  selected: Selection | undefined,
  width: number,
): string[] => {
  const numberWidth = Math.max(...pulls.map(pr => `#${pr.number}`.length));
  const shown = shownPulls(pulls, max);
  const more = shown.length < pulls.length ? [theme.fg("dim", ` +${pulls.length - shown.length} more`)] : [];
  const lines = shown.map(pr => {
    const number = theme.fg("dim", `#${pr.number}`.padEnd(numberWidth));
    const icon = working.has(pr.number) ? WORKING_ICON : stateIcon[pr.state];
    const title = pr.state === "closed" ? theme.fg("dim", pr.title) : pr.title;
    const line = ` ${number}  ${icon}  ${title}`;
    return pr.number === selected ? theme.inverse(truncateToWidth(line, width, undefined, true)) : line;
  });
  return [...more, ...lines];
};

// tf's state, then the most recently closed issues, then the open ones, pinned to the top of Pi. Newest open is on the bottom row.
// A blank header of the same height keeps chat, and tf's notices, from starting under it.
export const pullRequestPane = (
  open: (ctx: ExtensionContext, number: number) => Promise<void>,
  openStatus: (ctx: ExtensionContext) => void,
  openReview: (ctx: ExtensionContext) => void,
  openRelease: (ctx: ExtensionContext) => void,
) => {
  let context: ExtensionContext | undefined;
  let pulls: IssueStatus[] = [];
  let working = new Set<number>();
  let state = "…";
  let running: Kind | undefined;
  let fixing: number[] = [];
  let error: string | undefined;
  let review: ReviewBar | undefined;
  let releaseDue = false;
  let tui: TUI | undefined;
  let handle: OverlayHandle | undefined;
  let close: (() => void) | undefined;
  let stopListening: (() => void) | undefined;
  // By number, so the highlight follows the pull request across refreshes.
  let selected: Selection | undefined;
  // Set by dragging the bottom rule; lasts for the session.
  let draggedRows: number | undefined;
  let dragging = false;

  const height = (terminalRows: number) =>
    draggedRows === undefined ? paneRows(terminalRows) : fitPane(draggedRows, terminalRows);
  const focused = () => handle?.isFocused() ?? false;
  const shown = () => shownPulls(pulls, height(tui?.terminal.rows ?? 0) - 2);
  const rowStops = () => ["status" as const, ...(error === undefined ? shown().map(pr => pr.number) : [])];
  const statusCells = (): Selection[] => ["status", ...(review ? (["review"] as const) : []), "release"];
  const selectable = (): Selection[] => [...statusCells(), ...(error === undefined ? shown().map(pr => pr.number) : [])];
  const move = (step: number) => {
    const visible = rowStops();
    const index = visible.indexOf(onStatusRow(selected) || selected === undefined ? "status" : selected);
    // Down off the bottom row undoes the Up that took the pane.
    if (step > 0 && index === visible.length - 1) {
      handle?.unfocus();
      return;
    }
    selected = visible[Math.min(Math.max(index + step, 0), visible.length - 1)];
    tui?.requestRender();
  };
  const across = (step: number) => {
    const cells = statusCells();
    const index = selected === undefined ? -1 : cells.indexOf(selected);
    if (index === -1) {
      return;
    }
    selected = cells[Math.min(Math.max(index + step, 0), cells.length - 1)];
    tui?.requestRender();
  };

  const focus = () => {
    if (selected === undefined || !selectable().includes(selected)) {
      selected = rowStops().at(-1);
    }
    handle?.focus();
  };

  // Any other key returns focus to the input box and goes to it, so typing, Ctrl-C and Ctrl-D act as they do there.
  const handBack = (data: string) => {
    handle?.unfocus();
    if (tui) { focusedComponent(tui)?.handleInput?.(data); }
  };

  const enter = () => {
    if (!(context && selected !== undefined)) {
      return;
    }
    if (selected === "status") {
      openStatus(context);
    } else if (selected === "review") {
      openReview(context);
    } else if (selected === "release") {
      openRelease(context);
    } else {
      void open(context, selected).then(focus);
    }
  };

  const keyActions = [
    [Key.up, () => move(-1)],
    [Key.down, () => move(1)],
    [Key.right, () => across(1)],
    [Key.left, () => across(-1)],
    [Key.escape, () => handle?.unfocus()],
  ] as const;

  const render = (width: number, terminalRows: number, theme: Theme) => {
    const highlight = focused() ? selected : undefined;
    const lines =
      error === undefined
        ? rows(pulls, working, theme, height(terminalRows) - 2, highlight, width)
        : [theme.fg("error", ` issues: ${error}`)];
    const status = statusRow(` ${label(state, running, fixing)}`, review, releaseDue, theme, highlight, width);
    return [status, ...lines, rule(width, theme, focused())].map(line =>
      truncateToWidth(line, width),
    );
  };
  const update = () => tui?.requestRender();

  // Presses anywhere but the rule fall through to Pi's text selection.
  const handleMouse = (event: TuiMouseEvent) => {
    if (event.type === "press" && event.button === "left" && event.y === event.height - 1) {
      dragging = true;
      return { capture: true };
    }
    if (!dragging) {
      return;
    }
    if (event.type === "drag") {
      draggedRows = fitPane(event.y + 1, tui?.terminal.rows ?? 0);
    } else if (event.type === "release") {
      dragging = false;
    }
    return { handled: true };
  };

  return {
    attach: (ctx: ExtensionContext) => {
      context = ctx;
      ctx.ui.setHeader((ui, theme) => ({
        invalidate() {
          // Rendering reads live state; nothing is cached.
        },
        render: (width: number) => render(width, ui.terminal.rows, theme).map(() => ""),
      }));
      let editor: Component | null = null;
      // Up from an empty input box takes the pane, so Up no longer opens prompt history there.
      stopListening = ctx.ui.onTerminalInput(data => {
        const inEditor = editor !== null && tui !== undefined && focusedComponent(tui) === editor;
        if (!(inEditor && matchesKey(data, Key.up) && ctx.ui.getEditorText() === "")) {
          return;
        }
        focus();
        return { consume: true };
      });
      void ctx.ui.custom<void>(
        (ui, theme, _keybindings, done) => {
          tui = ui;
          // Pi focuses its input box before extensions start.
          editor = focusedComponent(ui);
          close = () => done();
          return {
            invalidate() {
              // Rendering reads live state; nothing is cached.
            },
            handleInput(data: string) {
              const action = keyActions.find(([key]) => matchesKey(data, key));
              if (action) {
                action[1]();
              } else if (matchesKey(data, Key.enter)) {
                enter();
              } else {
                handBack(data);
              }
            },
            handleMouse,
            render: (width: number) => render(width, ui.terminal.rows, theme),
          };
        },
        {
          overlay: true,
          overlayOptions: { anchor: "top-center", width: "100%", nonCapturing: true },
          onHandle: overlay => {
            handle = overlay;
          },
        },
      );
    },
    status: (text: string, inProgress?: Kind, redIssues: number[] = []) => {
      state = text.split("\n")[0] ?? text;
      running = inProgress;
      fixing = redIssues;
      update();
    },
    review: (bar: ReviewBar | undefined) => {
      review = bar;
      if (selected === "review" && !bar) { selected = "status"; }
      update();
    },
    release: (due: boolean) => {
      releaseDue = due;
      update();
    },
    show: (next: IssueStatus[]) => {
      // recentIssues lists newest first.
      pulls = [...next].reverse();
      error = undefined;
      update();
    },
    working: (numbers: number[]) => {
      working = new Set(numbers);
      update();
    },
    fail: (message: string) => {
      error = message;
      update();
    },
    dispose: () => {
      stopListening?.();
      stopListening = undefined;
      handle?.hide();
      close?.();
      handle = undefined;
      close = undefined;
      tui = undefined;
    },
  };
};
