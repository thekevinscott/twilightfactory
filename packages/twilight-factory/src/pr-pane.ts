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
import { addNotice, issueRows, type Notice, shownRows, treeRows } from "./issue-rows.js";
import type { EpicView } from "./issue-view.js";
import type { FixPhase } from "./red-fixer.js";
import { flowing, label, loud, type ReviewBar, river, rule, statusRow } from "./status-row.js";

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

// Pi's TUI has getFocusedComponent; the TUI interface leaves it out.
const focusedComponent = (ui: TUI) =>
  (ui as TUI & { getFocusedComponent?: () => Component | null }).getFocusedComponent?.() ?? null;

export type Selection = number | "status" | "agent" | "review" | "release";

const onStatusRow = (s: Selection | undefined): s is "status" | "agent" | "review" | "release" => typeof s === "string";

// tf's state, then the most recently closed issues, then the open ones, pinned to the top of Pi. Newest open is on the bottom row.
// A blank header of the same height keeps chat, and tf's notices, from starting under it.
export const pullRequestPane = (
  open: (ctx: ExtensionContext, number: number, epic: () => EpicView | undefined, notices: () => Notice[]) => Promise<void>,
  openStatus: (ctx: ExtensionContext) => void,
  openAgent: (ctx: ExtensionContext) => void,
  openReview: (ctx: ExtensionContext) => void,
  openRelease: (ctx: ExtensionContext) => void,
  dispatch: (ctx: ExtensionContext, number: number) => void,
) => {
  let context: ExtensionContext | undefined;
  let pulls: IssueStatus[] = [];
  // Epics start collapsed; this lasts for the session.
  const expanded = new Set<number>();
  let working = new Set<number>();
  let conflicted = new Set<number>();
  const notices = new Map<number, Notice[]>();
  let phases = new Map<number, string>();
  let state = "…";
  let running: Kind | undefined;
  let fixing: number[] = [];
  let phase: FixPhase | undefined;
  let error: string | undefined;
  let agent: string | undefined;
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
  const shown = () => shownRows(treeRows(pulls, expanded), height(tui?.terminal.rows ?? 0) - 2);
  const rowStops = () => ["status" as const, ...(error === undefined ? shown().map(row => row.issue.number) : [])];
  const statusCells = (): Selection[] => ["status", ...(agent === undefined ? [] : (["agent"] as const)), ...(review ? (["review"] as const) : []), "release"];
  const selectable = (): Selection[] => [...statusCells(), ...(error === undefined ? shown().map(row => row.issue.number) : [])];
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
  // On an issue row, Right and Left open and close the tree; on a sub-issue, Left goes up to its epic.
  const branch = (expand: boolean) => {
    const row = shown().find(({ issue }) => issue.number === selected);
    if (!row) { return; }
    if (row.epic !== undefined) {
      if (!expand) { selected = row.epic; }
    } else if (row.issue.subIssues?.length) {
      if (expand) { expanded.add(row.issue.number); } else { expanded.delete(row.issue.number); }
    }
    tui?.requestRender();
  };
  const across = (step: number) => {
    if (typeof selected === "number") {
      branch(step > 0);
      return;
    }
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
    } else if (selected === "agent") {
      openAgent(context);
    } else if (selected === "review") {
      openReview(context);
    } else if (selected === "release") {
      openRelease(context);
    } else {
      const number = selected;
      const epic = () => {
        const issue = pulls.find(pull => pull.number === number && pull.subIssues?.length);
        return issue && { issue, working, conflicted };
      };
      void open(context, number, epic, () => notices.get(number) ?? []).then(focus);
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
        ? issueRows(treeRows(pulls, expanded), expanded, working, conflicted, phases, theme, height(terminalRows) - 2, highlight, width, notices)
        : [theme.fg("error", ` issues: ${error}`)];
    const status = statusRow(` ${loud(label(state, running, fixing, phase, flow.text()), theme)}`, agent, review, releaseDue, theme, highlight, width);
    const bottom = rule(width, theme, focused(), typeof highlight === "number");
    return [status, ...lines, bottom].map(line => truncateToWidth(line, width));
  };
  const update = () => tui?.requestRender();
  const flow = river(update);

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
              } else if (data === "a" && context && typeof selected === "number") {
                dispatch(context, selected);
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
    status: (text: string, inProgress?: Kind, issues: number[] = [], fixPhase?: FixPhase) => {
      state = text.split("\n")[0] ?? text;
      running = inProgress;
      fixing = issues;
      phase = fixPhase;
      flow.flow(flowing(state, running, fixing));
      update();
    },
    agent: (name: string | undefined) => {
      agent = name;
      if (selected === "agent" && name === undefined) { selected = "status"; }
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
      // paneIssues lists newest first.
      pulls = [...next].reverse();
      error = undefined;
      update();
    },
    working: (numbers: number[]) => {
      working = new Set(numbers);
      update();
    },
    conflicted: (numbers: number[]) => {
      conflicted = new Set(numbers);
      update();
    },
    merged: flow.merged,
    phases: (next: Map<number, string>) => {
      phases = next;
      update();
    },
    notice: (numbers: number[], text: string) => { addNotice(notices, numbers, text); update(); },
    fail: (message: string) => {
      error = message;
      update();
    },
    dispose: () => {
      flow.flow(false);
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
