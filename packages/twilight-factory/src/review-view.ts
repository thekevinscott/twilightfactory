import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Key, type KeyId, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { lastReviewedCommit } from "./reviews.js";

// Title and rule above the scrolling part; the key hint below it.
const CHROME_ROWS = 3;

const HINT = " j/k scroll · g/G top/bottom · Ctrl-d/Ctrl-u half page · Esc back";

const short = (sha: string) => sha.slice(0, 7);

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Range = { kind: "diff"; from: string; to: string; lines: string[] } | { kind: "empty"; text: string };

const git = async (cwd: string, args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, maxBuffer: 512 * 1024 * 1024 })).stdout;

const loadRange = async (cwd: string): Promise<Range> => {
  const to = (await git(cwd, ["rev-parse", "refs/remotes/origin/main"])).trim();
  const from = await lastReviewedCommit(cwd);
  if (from === undefined) { return { kind: "empty", text: "No review yet: reviews/ has no record to start from" }; }
  if (from === to) { return { kind: "empty", text: `Nothing to review: main is at ${short(to)}, already reviewed` }; }
  const diff = await git(cwd, ["diff", "--no-color", `${from}..${to}`]);
  return { kind: "diff", from, to, lines: diff.replace(/\n$/, "").replaceAll("\t", "    ").split("\n") };
};

// Only a file's own headers: a wrapped row of `i++` reads +++ too.
const HEADER = /^(?:\+\+\+ (?:b\/|\/dev\/null)|--- (?:a\/|\/dev\/null))/;

const paint = (theme: Theme, line: string) => {
  if (HEADER.test(line)) { return line; }
  if (line.startsWith("+")) { return theme.fg("toolDiffAdded", line); }
  if (line.startsWith("-")) { return theme.fg("toolDiffRemoved", line); }
  return line;
};

const cut = (text: string, first: number, rest: number) => {
  const pieces = [""];
  let width = 0;
  for (const char of text) {
    const size = visibleWidth(char);
    if (width + size > (pieces.length === 1 ? first : rest)) {
      pieces.push("");
      width = 0;
    }
    pieces[pieces.length - 1] += char;
    width += size;
  }
  return pieces;
};

// A line wider than the window, as rows that each repeat its +/- gutter, so scrolling counts rows and colour holds (#883).
const wrap = (diff: string[], width: number) =>
  diff.flatMap(line => {
    if (visibleWidth(line) <= width) { return [line]; }
    const gutter = /^[+\- ]/.test(line) && !HEADER.test(line) ? line.slice(0, 1) : "";
    const [head = "", ...tail] = cut(line, width, Math.max(1, width - gutter.length));
    return [head, ...tail.map(piece => gutter + piece)];
  });

// One file's diff from GitHub's patch, with the git headers the view colours as it does main's diff.
export interface FilePatch {
  name: string;
  patch?: string;
}

const patchLines = (files: FilePatch[]): string[] =>
  files.flatMap(({ name, patch }) => [
    `diff --git a/${name} b/${name}`,
    `--- a/${name}`,
    `+++ b/${name}`,
    ...(patch === undefined ? ["(no patch: binary or too large)"] : patch.replaceAll("\t", "    ").split("\n")),
  ]);

const showDiff = (ctx: ExtensionContext, load: () => Promise<Range>, subtitle: (range: Range | undefined) => string): Promise<void> =>
  ctx.ui.custom<void>(
    (tui, theme, keybindings, done) => {
      let range: Range | undefined;
      let failure: string | undefined;
      let top = 0;
      let { columns } = tui.terminal;
      let wrapped: { lines: string[]; width: number; rows: string[] } | undefined;
      const viewport = () => Math.max(1, tui.terminal.rows - CHROME_ROWS);

      load().then(
        loaded => {
          range = loaded;
          tui.requestRender();
        },
        (error: unknown) => {
          failure = message(error);
          tui.requestRender();
        },
      );

      const body = (): string[] => {
        if (failure !== undefined) { return [theme.fg("error", ` ${failure}`)]; }
        if (range === undefined) { return [theme.fg("dim", " loading…")]; }
        if (range.kind === "empty") { return [` ${range.text}`]; }
        if (wrapped?.lines !== range.lines || wrapped.width !== columns) {
          wrapped = { lines: range.lines, width: columns, rows: wrap(range.lines, columns) };
        }
        return wrapped.rows;
      };

      const scroll = (to: number) => {
        top = Math.max(0, Math.min(to, body().length - viewport()));
      };
      const half = () => Math.floor(viewport() / 2);

      const keys: [string, () => void][] = [
        ["j", () => scroll(top + 1)],
        [Key.down, () => scroll(top + 1)],
        ["k", () => scroll(top - 1)],
        [Key.up, () => scroll(top - 1)],
        ["g", () => scroll(0)],
        [Key.home, () => scroll(0)],
        ["G", () => scroll(Number.MAX_SAFE_INTEGER)],
        [Key.end, () => scroll(Number.MAX_SAFE_INTEGER)],
        [Key.ctrl("d"), () => scroll(top + half())],
        [Key.ctrl("u"), () => scroll(top - half())],
      ];

      const title = () => ` ${theme.bold("Review")}${subtitle(range)}`;

      return {
        invalidate() {
          // Rendering reads live state; nothing is cached.
        },
        handleInput(data: string) {
          if (keybindings.matches(data, "tui.select.cancel") || data === "q") {
            done();
            return;
          }
          const action = keys.find(([key]) => (key.length === 1 ? data === key : matchesKey(data, key as KeyId)))?.[1];
          if (action) {
            action();
            tui.requestRender();
          }
        },
        render(width: number) {
          columns = width;
          const shown = body()
            .slice(top, top + viewport())
            .map(line => (range?.kind === "diff" ? paint(theme, line) : line));
          return [
            title(),
            theme.fg("borderMuted", "─".repeat(width)),
            ...shown,
            ...Array.from({ length: viewport() - shown.length }, () => ""),
            theme.fg("dim", HINT),
          ]
            .slice(0, tui.terminal.rows)
            .map(line => truncateToWidth(line, width));
        },
      };
    },
    { overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } },
  );

// Takes over Pi's whole window until Esc.
export const openReview = (ctx: ExtensionContext): Promise<void> =>
  showDiff(ctx, () => loadRange(ctx.cwd), range =>
    range?.kind === "diff" ? `  ${short(range.from)}..${short(range.to)}` : "",
  );

// A pull request's diff in the same view, for the drilldown of an issue waiting on Kevin (#519).
export const openPullRequestDiff = (ctx: ExtensionContext, number: number, files: FilePatch[]): Promise<void> =>
  showDiff(ctx, async () => ({ kind: "diff", from: "", to: "", lines: patchLines(files) }), () => `  PR #${number}`);
