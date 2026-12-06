import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Editor,
  Key,
  matchesKey,
  type OverlayHandle,
  type TUI,
  type TuiMouseEvent,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { Kind } from "twilight-gh";
import { noMarks } from "./issue-marks.js";
import { addNotice, issueRows, type Notice, shownRows, treeRows } from "./issue-rows.js";
import type { IssueView } from "./issue-view.js";
import { mergedFade } from "./merged-fade.js";
import { fitPane, focusedComponent } from "./pane-layout.js";
import { type FixPhase, label, loud, type ReviewBar, type RunTiming, rule, statusRow } from "./status-row.js";
import type { IssueStatus } from "./pane-issues.js";

export type Selection = number | "status" | "agent" | "review" | "release";

const onStatusRow = (s: Selection | undefined): s is "status" | "agent" | "review" | "release" => typeof s === "string";

// tf's state, then the most recently closed issues, then the open ones, pinned to the top of Pi. Newest open is on the bottom row.
// A blank header of the same height keeps chat, and tf's notices, from starting under it.
export const pullRequestPane = (
  open: (ctx: ExtensionContext, number: number, row: () => IssueView | undefined, notices: () => Notice[]) => Promise<void>,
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
  const marks = noMarks();
  const notices = new Map<number, Notice[]>();
  let state = "…";
  let running: Kind | undefined;
  let fixing: number[] = [];
  let phase: FixPhase | undefined;
  let timing: RunTiming | undefined;
  let error: string | undefined;
  let agent: string | undefined;
  let review: ReviewBar | undefined;
  let releaseDue = false;
  let warning: string | undefined;
  let tui: TUI | undefined;
  let handle: OverlayHandle | undefined;
  let close: (() => void) | undefined;
  let stopListening: (() => void) | undefined;
  // The input box Up took the pane from. Focus goes back to it, not to whatever had focus when the pane started:
  // after a reload that is Pi's "Reloading…" box, gone by then, and keys sent to it are lost (#509).
  let editor: Component | undefined;
  // By number, so the highlight follows the pull request across refreshes.
  let selected: Selection | undefined;
  // Set by dragging the bottom rule; lasts for the session.
  let draggedRows: number | undefined;
  let dragging = false;

  // A cap, not a size: the pane draws only the rows it has, and chat takes the rest.
  const height = (terminalRows: number) => fitPane(draggedRows ?? terminalRows, terminalRows);
  const focused = () => handle?.isFocused() ?? false;
  const fades = mergedFade(() => tui?.requestRender(), () => (focused() && typeof selected === "number" ? selected : undefined));
  const shown = () => shownRows(treeRows(fades.rows(pulls), expanded), height(tui?.terminal.rows ?? 0) - 2);
  const rowStops = () => ["status" as const, ...(error === undefined ? shown().map(row => row.issue.number) : [])];
  const statusCells = (): Selection[] => ["status", ...(agent === undefined ? [] : (["agent"] as const)), ...(review ? (["review"] as const) : []), "release"];
  const selectable = (): Selection[] => [...statusCells(), ...(error === undefined ? shown().map(row => row.issue.number) : [])];
  const move = (step: number) => {
    const visible = rowStops();
    const index = visible.indexOf(onStatusRow(selected) || selected === undefined ? "status" : selected);
    // Down off the bottom row undoes the Up that took the pane.
    if (step > 0 && index === visible.length - 1) {
      unfocus();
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

  const unfocus = () => handle?.unfocus(editor ? { target: editor } : undefined);

  const focus = () => {
    if (selected === undefined || !selectable().includes(selected)) {
      selected = rowStops().at(-1);
    }
    handle?.focus();
  };

  // Any other key returns focus to the input box and goes to it, so typing, Ctrl-C and Ctrl-D act as they do there.
  const handBack = (data: string) => {
    unfocus();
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
      // The issue's pane row, read on every render: its machine's icon heads the view, and an epic's sub-issues show below.
      const row = () => {
        const issue = pulls.flatMap(pull => [pull, ...(pull.subIssues ?? [])]).find(pull => pull.number === number);
        return issue && { issue, marks };
      };
      void open(context, number, row, () => notices.get(number) ?? []).then(focus);
    }
  };

  const keyActions = [
    [Key.up, () => move(-1)],
    [Key.down, () => move(1)],
    [Key.right, () => across(1)],
    [Key.left, () => across(-1)],
    [Key.escape, unfocus],
  ] as const;

  const render = (width: number, terminalRows: number, theme: Theme) => {
    const highlight = focused() ? selected : undefined;
    const lines =
      error === undefined
        ? issueRows(treeRows(fades.rows(pulls), expanded), expanded, marks, fades.opacity, theme, height(terminalRows) - 2, highlight, width, notices)
        : [theme.fg("error", ` issues: ${error}`)];
    const warned = warning === undefined ? "" : theme.fg("warning", ` · ⚠ ${warning}`);
    const status = statusRow(` ${loud(label(state, running, fixing, phase, timing), theme)}${warned}`, agent, review, releaseDue, theme, highlight, width);
    const bottom = rule(width, theme, focused(), typeof highlight === "number");
    return [status, ...lines, bottom].map(line => truncateToWidth(line, width));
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
      // Up from an empty input box takes the pane, so Up no longer opens prompt history there.
      // Pi's input box is the one Editor that takes focus; dialogs focus their own wrappers. It is looked up on each
      // press, not kept from start: a reload starts the extension while Pi's "Reloading…" box has focus (#504).
      stopListening = ctx.ui.onTerminalInput(data => {
        const current = tui && focusedComponent(tui);
        if (!(current instanceof Editor && matchesKey(data, Key.up) && ctx.ui.getEditorText() === "")) {
          return;
        }
        editor = current;
        focus();
        return { consume: true };
      });
      void ctx.ui.custom<void>(
        (ui, theme, _keybindings, done) => {
          tui = ui;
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
    status: (text: string, inProgress?: Kind, issues: number[] = [], fixPhase?: FixPhase, runTiming?: RunTiming) => {
      state = text.split("\n")[0] ?? text;
      running = inProgress;
      timing = runTiming;
      fixing = issues;
      phase = fixPhase;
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
    warn: (text: string | undefined) => { warning = text; update(); },
    release: (due: boolean) => { releaseDue = due; update(); },
    show: (next: IssueStatus[]) => {
      fades.track(pulls, next);
      // paneIssues lists newest first.
      pulls = [...next].reverse();
      error = undefined;
      update();
    },
    working: (numbers: number[], asking: number[] = []) => {
      marks.working = new Set(numbers);
      marks.asking = new Set(asking);
      update();
    },
    conflicted: (numbers: number[], inReview: number[] = [], awaiting: number[] = []) => {
      marks.conflicted = new Set(numbers);
      marks.inReview = new Set(inReview);
      marks.awaiting = new Set(awaiting);
      update();
    },
    phases: (next: Map<number, string>) => {
      marks.phases = next;
      update();
    },
    notice: (numbers: number[], text: string) => { addNotice(notices, numbers, text); update(); },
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
      editor = undefined;
    },
  };
};
