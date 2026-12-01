import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth, type KeyId, type OverlayHandle, type TUI } from "@earendil-works/pi-tui";
import type { IssueStatus } from "twilight-gh";

// Rows of issues before the oldest fold into "+N more"; the rule under them makes one more.
const MAX_ROWS = 10;

// Free in Pi's built-in keybindings on every platform.
export const PANE_KEY: KeyId = "alt+r";

const stateColor = { open: "accent", closed: "success" } as const;

const labels: Record<string, [dot: string, text: string]> = {
  "…": ["⚪", "checking"],
  STOP: ["⚪", "waiting"],
  GO_PLAIN: ["🔵", "tests due"],
  GO_MEASURED: ["🔵", "tests due"],
  FILE_ISSUE: ["🔴", "red"],
  SIGN_IN: ["🟡", "sign in to GitHub"],
};

const label = (state: string): string => {
  const known = labels[state];
  if (known) { return `${known[0]} ${known[1]}`; }
  return `🔴 ${state.replace(/ - https?:\/\/\S+$/, "")}`;
};

// Overflow drops rows from the top, so the newest open issues, next to the input box, stay in view.
const shownPulls = (pulls: IssueStatus[]) => (pulls.length > MAX_ROWS ? pulls.slice(-(MAX_ROWS - 1)) : pulls);

const rows = (pulls: IssueStatus[], theme: Theme, selected: number | undefined, width: number): string[] => {
  const numberWidth = Math.max(...pulls.map(pr => `#${pr.number}`.length));
  const shown = shownPulls(pulls);
  const more = shown.length < pulls.length ? [theme.fg("dim", ` +${pulls.length - shown.length} more`)] : [];
  const lines = shown.map(pr => {
    const number = theme.fg("dim", `#${pr.number}`.padEnd(numberWidth));
    const state = theme.fg(stateColor[pr.state], pr.state.padEnd(6));
    const line = ` ${number}  ${state}  ${pr.title}`;
    return pr.number === selected ? theme.inverse(truncateToWidth(line, width, undefined, true)) : line;
  });
  return [...more, ...lines];
};

// tf's state, then the most recently closed issues, then the open ones, pinned to the top of Pi. Newest open is on the bottom row.
// A blank header of the same height keeps chat, and tf's notices, from starting under it.
export const pullRequestPane = () => {
  let pulls: IssueStatus[] = [];
  let state = "…";
  let error: string | undefined;
  let tui: TUI | undefined;
  let handle: OverlayHandle | undefined;
  let close: (() => void) | undefined;
  // By number, so the highlight follows the pull request across refreshes.
  let selected: number | undefined;

  const focused = () => handle?.isFocused() ?? false;
  const move = (step: number) => {
    const shown = shownPulls(pulls);
    const index = shown.findIndex(pr => pr.number === selected);
    selected = shown[Math.min(Math.max(index + step, 0), shown.length - 1)]?.number;
    tui?.requestRender();
  };

  const render = (width: number, theme: Theme) => {
    const highlight = focused() ? selected : undefined;
    const lines = error === undefined ? rows(pulls, theme, highlight, width) : [theme.fg("error", ` issues: ${error}`)];
    return [` ${label(state)}`, ...lines, theme.fg("borderMuted", "─".repeat(width))].map(line =>
      truncateToWidth(line, width),
    );
  };
  const update = () => tui?.requestRender();

  return {
    attach: (ctx: ExtensionContext) => {
      ctx.ui.setHeader((_ui, theme) => ({
        invalidate() {
          // Rendering reads live state; nothing is cached.
        },
        render: (width: number) => render(width, theme).map(() => ""),
      }));
      void ctx.ui.custom<void>(
        (ui, theme, _keybindings, done) => {
          tui = ui;
          close = () => done();
          return {
            invalidate() {
              // Rendering reads live state; nothing is cached.
            },
            handleInput(data: string) {
              if (matchesKey(data, Key.up)) {
                move(-1);
              } else if (matchesKey(data, Key.down)) {
                move(1);
              } else if (matchesKey(data, Key.escape) || matchesKey(data, PANE_KEY)) {
                handle?.unfocus();
              }
            },
            render: (width: number) => render(width, theme),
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
    // Pi only runs extension shortcuts from the input box, so the pane handles the key itself while focused.
    toggle: () => {
      if (!handle) {
        return;
      }
      if (focused()) {
        handle.unfocus();
      } else {
        if (shownPulls(pulls).every(pr => pr.number !== selected)) {
          selected = shownPulls(pulls).at(-1)?.number;
        }
        handle.focus();
      }
    },
    status: (text: string) => {
      state = text.split("\n")[0] ?? text;
      update();
    },
    show: (next: IssueStatus[]) => {
      // recentIssues lists newest first.
      pulls = [...next].reverse();
      error = undefined;
      update();
    },
    fail: (message: string) => {
      error = message;
      update();
    },
    dispose: () => {
      handle?.hide();
      close?.();
      handle = undefined;
      close = undefined;
      tui = undefined;
    },
  };
};
