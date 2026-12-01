import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Input, Key, type KeyId, matchesKey, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type * as gh from "twilight-gh";
import { tuicrPath } from "twilight-tuicr";
import type { NewTest } from "./new-tests.js";
import { groupedTests } from "./review-groups.js";
import { type Body, type Section, stops, testRows } from "./review-tree.js";
import { lastReviewedCommit, type ReviewComment, saveReview } from "./reviews.js";

// Header and rule above the scrolling part; the key hint below it.
const CHROME_ROWS = 3;

const short = (sha: string) => sha.slice(0, 7);

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Range =
  | { kind: "review"; from: string; to: string; tests: NewTest[]; sections: Section[]; pullRequests: number; problem: string | undefined }
  | { kind: "empty"; text: string };

const loadRange = async (cwd: string, deps: ReviewDeps): Promise<Range> => {
  const to = (await promisify(execFile)("git", ["rev-parse", "refs/remotes/origin/main"], { cwd })).stdout.trim();
  const from = await lastReviewedCommit(cwd);
  if (from === undefined) { return { kind: "empty", text: "No review yet: reviews/ has no record to start from" }; }
  if (from === to) { return { kind: "empty", text: `Nothing to review: main is at ${short(to)}, already reviewed` }; }
  return { kind: "review", from, to, ...(await groupedTests(cwd, from, to, deps.github, deps.repo)) };
};

// tuicr draws on /dev/tty when given --stdout, so stdout carries only its export.
const runTuicr = (cwd: string, from: string, to: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const command = process.env.TF_TUICR || tuicrPath();
    const child = spawn(command, ["-r", `${from}..${to}`, "--stdout", "--no-update-check"], {
      cwd,
      stdio: ["inherit", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", error =>
      reject(
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error(`${command} not found: run \`just install\` to fetch tuicr, or set TF_TUICR`)
          : error,
      ),
    );
    child.on("close", code => {
      if (code === 0) {
        resolve(stdout);
        return;
      }
      const last = stderr.trim().split("\n").at(-1);
      reject(new Error([`tuicr exited with code ${code}`, last].filter(Boolean).join(": ")));
    });
  });

// tuicr's export opens with a preamble; the numbered comments are what the record keeps.
const numberedComments = (exported: string) => {
  const start = exported.search(/^\d+\. /m);
  return start === -1 ? "" : exported.slice(start).trim();
};

const handOver = async <T>(tui: TUI, run: () => Promise<T>): Promise<T> => {
  tui.stop();
  try {
    return await run();
  } finally {
    tui.start();
    tui.requestRender(true);
  }
};

const HINT = " j/k move · Enter open/close · c comment · s src in tuicr · w save · Esc back";

const srcLines = (theme: Theme, src: string | undefined): string[] => {
  const heading = theme.bold(" src");
  if (src === undefined) { return [heading, theme.fg("dim", " Press s to review the src diff in tuicr.")]; }
  return [heading, ...(src ? src.split("\n").map(line => ` ${line}`) : [theme.fg("dim", " No comments.")])];
};

const keepInView = (top: number, row: number, viewport: number, length: number) => {
  const shifted = Math.min(Math.max(top, row - viewport + 2), row);
  return Math.max(0, Math.min(shifted, length - viewport));
};

const title = (theme: Theme, range: Range | undefined) => {
  if (range?.kind !== "review") { return ` ${theme.bold("Review")}`; }
  const count = range.tests.length;
  const label = count === 1 ? "1 new test" : `${count} new tests`;
  const prs = range.pullRequests === 1 ? "1 PR" : `${range.pullRequests} PRs`;
  const where = range.pullRequests > 0 ? ` in ${prs}` : "";
  return ` ${theme.bold("Review")}  ${short(range.from)}..${short(range.to)}  · ${label}${where}`;
};

export interface ReviewDeps {
  github: () => Promise<ReturnType<typeof gh.client>>;
  repo: () => Promise<string>;
}

// Takes over Pi's whole window until Esc. Tests come first; `s` hands the terminal to tuicr for src.
export const openReview = (ctx: ExtensionContext, deps: ReviewDeps): Promise<void> =>
  ctx.ui.custom<void>(
    (tui, theme, keybindings, done) => {
      let range: Range | undefined;
      let failure: string | undefined;
      let note: string | undefined;
      let selected = 0;
      let top = 0;
      let src: string | undefined;
      let input: Input | undefined;
      let busy = false;
      const expanded = new Set<number>();
      const open = new Set<number>();
      const comments = new Map<number, string[]>();
      const viewport = () => Math.max(1, tui.terminal.rows - CHROME_ROWS);

      loadRange(ctx.cwd, deps).then(
        loaded => {
          range = loaded;
          if (loaded.kind === "review") { note = loaded.problem; }
          tui.requestRender();
        },
        (error: unknown) => {
          failure = message(error);
          tui.requestRender();
        },
      );

      const tests = () => (range?.kind === "review" ? range.tests : []);
      const order = () => (range?.kind === "review" ? stops(range.sections, open) : []);
      const stop = () => order()[selected];

      const testComments = (): ReviewComment[] =>
        tests().flatMap((test, index) => (comments.get(index) ?? []).map(text => ({ file: test.file, line: test.line, text })));

      const openSrc = async () => {
        if (range?.kind !== "review") { return; }
        const { from, to } = range;
        try {
          src = numberedComments(await handOver(tui, () => runTuicr(ctx.cwd, from, to)));
          note = undefined;
        } catch (error) {
          note = message(error);
        }
        tui.requestRender();
      };

      const save = async () => {
        if (range?.kind !== "review") { return; }
        note = "saving…";
        tui.requestRender();
        try {
          const saved = await saveReview(ctx.cwd, await deps.github(), await deps.repo(), {
            from: range.from,
            to: range.to,
            tests: testComments(),
            src: src ?? "",
          });
          note = `Saved ${saved.file} in #${saved.number}`;
        } catch (error) {
          note = `Save failed: ${message(error)}`;
        }
        tui.requestRender();
      };

      const startComment = () => {
        const at = stop();
        if (at?.kind !== "test") { return; }
        input = new Input();
        input.focused = true;
        input.onSubmit = value => {
          if (value.trim()) { comments.set(at.index, [...(comments.get(at.index) ?? []), value.trim()]); }
          input = undefined;
          tui.requestRender();
        };
        input.onEscape = () => {
          input = undefined;
          tui.requestRender();
        };
      };

      const move = (to: number) => {
        selected = Math.max(0, Math.min(to, order().length - 1));
      };

      const run = (task: () => Promise<void>) => {
        if (busy) { return; }
        busy = true;
        void task().finally(() => {
          busy = false;
        });
      };

      const keys: [string, () => void][] = [
        ["j", () => move(selected + 1)],
        [Key.down, () => move(selected + 1)],
        ["k", () => move(selected - 1)],
        [Key.up, () => move(selected - 1)],
        ["g", () => move(0)],
        [Key.home, () => move(0)],
        ["G", () => move(order().length - 1)],
        [Key.end, () => move(order().length - 1)],
        [Key.ctrl("d"), () => move(selected + Math.floor(viewport() / 2))],
        [Key.ctrl("u"), () => move(selected - Math.floor(viewport() / 2))],
        [
          Key.enter,
          () => {
            const at = stop();
            if (at?.kind === "section" && !open.delete(at.section)) { open.add(at.section); }
            if (at?.kind === "test" && !expanded.delete(at.index)) { expanded.add(at.index); }
          },
        ],
        ["c", startComment],
        ["s", () => run(openSrc)],
        ["w", () => run(save)],
      ];

      // The body, and the line each test's row starts on, so the selection can be kept in view.
      const body = (width: number): Body => {
        const heading = theme.bold(" New tests");
        if (failure !== undefined) { return { lines: [heading, theme.fg("error", ` ${failure}`)], rows: [] }; }
        if (range === undefined) { return { lines: [heading, theme.fg("dim", " loading…")], rows: [] }; }
        if (range.kind === "empty") { return { lines: [heading, ` ${range.text}`], rows: [] }; }
        const table = testRows({ theme, sections: range.sections, open, stop: stop(), expanded, comments, input, width });
        return { lines: [heading, ...table.lines, "", ...srcLines(theme, src)], rows: table.rows.map(row => row + 1) };
      };

      return {
        invalidate() {
          input?.invalidate();
        },
        handleInput(data: string) {
          if (input) {
            input.handleInput(data);
            tui.requestRender();
            return;
          }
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
          const { lines, rows } = body(width);
          top = keepInView(top, rows[selected] ?? 0, viewport(), lines.length);
          const shown = lines.slice(top, top + viewport());
          return [
            title(theme, range),
            theme.fg("borderMuted", "─".repeat(width)),
            ...shown,
            ...Array.from({ length: viewport() - shown.length }, () => ""),
            note === undefined ? theme.fg("dim", HINT) : ` ${note}`,
          ]
            .slice(0, tui.terminal.rows)
            .map(line => truncateToWidth(line, width));
        },
      };
    },
    { overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } },
  );
