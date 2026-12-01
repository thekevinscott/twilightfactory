import { type ExtensionContext, getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Key, type KeyId, Markdown, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { IssueDetail } from "twilight-gh";

// Header, byline and rule above the scrolling part; the key hint below it.
const CHROME_ROWS = 4;

const rule = (theme: Theme, width: number) => theme.fg("borderMuted", "─".repeat(width));

const content = (issue: IssueDetail, theme: Theme, width: number): string[] => {
  const markdown = (text: string) => [...new Markdown(text, 1, 0, getMarkdownTheme()).render(width)];
  const comments = issue.comments.flatMap(comment => [
    "",
    rule(theme, width),
    ` ${theme.bold(comment.author)} ${theme.fg("dim", comment.createdAt.slice(0, 10))}`,
    ...markdown(comment.body),
  ]);
  return [...markdown(issue.body || "_No description._"), ...comments];
};

const heading = (issue: IssueDetail, theme: Theme): [string, string] => {
  const state = theme.fg(issue.state === "open" ? "accent" : "success", issue.state);
  const labels = issue.labels.length > 0 ? ` · ${issue.labels.join(", ")}` : "";
  const id = theme.fg("dim", `#${issue.number}`);
  return [
    ` ${id}  ${state}  ${theme.bold(issue.title)}`,
    theme.fg("dim", ` ${issue.author}${labels}`),
  ];
};

// Takes over Pi's whole window until Esc.
export const showIssue = (ctx: ExtensionContext, number: number, load: () => Promise<IssueDetail>): Promise<void> =>
  ctx.ui.custom<void>(
    (tui, theme, _keybindings, done) => {
      let issue: IssueDetail | undefined;
      let failure: string | undefined;
      let cached: { width: number; lines: string[] } | undefined;
      let length = 0;
      let top = 0;
      const viewport = () => Math.max(1, tui.terminal.rows - CHROME_ROWS);
      const clamp = (to: number) => Math.max(0, Math.min(to, length - viewport()));
      const keys: [KeyId, () => number][] = [
        [Key.up, () => top - 1],
        [Key.down, () => top + 1],
        [Key.pageUp, () => top - viewport()],
        [Key.pageDown, () => top + viewport()],
        [Key.home, () => 0],
        [Key.end, () => length],
      ];

      load().then(
        loaded => {
          issue = loaded;
          tui.requestRender();
        },
        (error: unknown) => {
          failure = error instanceof Error ? error.message : String(error);
          tui.requestRender();
        },
      );

      const lines = (width: number): string[] => {
        if (failure !== undefined) { return [theme.fg("error", ` ${failure}`)]; }
        if (issue === undefined) { return [theme.fg("dim", " loading…")]; }
        if (cached?.width !== width) { cached = { width, lines: content(issue, theme, width) }; }
        return cached.lines;
      };

      return {
        invalidate() {
          cached = undefined;
        },
        handleInput(data: string) {
          if (matchesKey(data, Key.escape)) {
            done();
            return;
          }
          const scroll = keys.find(([key]) => matchesKey(data, key))?.[1];
          if (scroll) {
            top = clamp(scroll());
            tui.requestRender();
          }
        },
        render(width: number) {
          const all = lines(width);
          ({ length } = all);
          top = clamp(top);
          const shown = all.slice(top, top + viewport());
          const [title, byline] = issue === undefined ? [theme.fg("dim", ` #${number}`), ""] : heading(issue, theme);
          const position = `${Math.min(top + viewport(), length)}/${length}`;
          return [
            title,
            byline,
            rule(theme, width),
            ...shown,
            ...Array.from({ length: viewport() - shown.length }, () => ""),
            theme.fg("dim", ` ↑↓ PgUp PgDn scroll · Esc back · ${position}`),
          ]
            .slice(0, tui.terminal.rows)
            .map(line => truncateToWidth(line, width));
        },
      };
    },
    { overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } },
  );
