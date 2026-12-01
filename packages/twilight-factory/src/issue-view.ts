import { type ExtensionContext, getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Key, type KeyId, Markdown, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { IssueDetail, IssueStatus } from "twilight-gh";
import { issueIcon, type Notice } from "./issue-rows.js";

// Header, byline and rule above the scrolling part; the key hint below it. An attached agent adds a row.
const CHROME_ROWS = 4;

// The same key as on the pane's issue rows.
const DISPATCH_KEY = "a";

// The agent on the drilldown's issue; `phase` is undefined while there is none.
export interface IssueAgent {
  phase: () => string | undefined;
  pullRequest: () => Promise<number | undefined>;
  dispatch: () => void;
  open: () => Promise<void>;
  onChange: (listener: () => void) => () => void;
}

const stateIcon = { open: "🟢", closed: "🟣" } as const;

const rule = (theme: Theme, width: number) => theme.fg("borderMuted", "─".repeat(width));

// Read on every render, so the 🟠 marks follow agents as they start and stop.
export interface EpicView {
  issue: IssueStatus;
  working: Set<number>;
  conflicted: Set<number>;
}

const subIssueLines = ({ issue, working, conflicted }: EpicView, theme: Theme, width: number): string[] => {
  const subs = issue.subIssues ?? [];
  const numberWidth = Math.max(...subs.map(sub => `#${sub.number}`.length));
  const progress = issue.progress ? `  ${issue.progress.done}/${issue.progress.total}` : "";
  return [
    "",
    rule(theme, width),
    ` ${theme.bold("Sub-issues")}${theme.fg("dim", progress)}`,
    ...subs.map(sub => {
      const title = sub.state === "closed" ? theme.fg("dim", sub.title) : sub.title;
      const id = theme.fg("dim", `#${sub.number}`.padEnd(numberWidth));
      return ` ${id}  ${issueIcon(sub, working, conflicted)}  ${title}`;
    }),
  ];
};

const noticeLines = (notices: Notice[], theme: Theme, width: number): string[] =>
  notices.length === 0
    ? []
    : [
        ` ${theme.bold("Notices")}`,
        ...notices.map(({ time, text }) => ` ${theme.fg("dim", time.toLocaleTimeString("en-GB"))}  ${text}`),
        rule(theme, width),
      ];

const content = (issue: IssueDetail, theme: Theme, width: number): { body: string[]; comments: string[] } => {
  const markdown = (text: string) => [...new Markdown(text, 1, 0, getMarkdownTheme()).render(width)];
  const comments = issue.comments.flatMap(comment => [
    "",
    rule(theme, width),
    ` ${theme.bold(comment.author)} ${theme.fg("dim", comment.createdAt.slice(0, 10))}`,
    ...markdown(comment.body),
  ]);
  return { body: markdown(issue.body || "_No description._"), comments };
};

const heading = (issue: IssueDetail, theme: Theme): [string, string] => {
  const labels = issue.labels.length > 0 ? ` · ${issue.labels.join(", ")}` : "";
  const id = theme.fg("dim", `#${issue.number}`);
  return [
    ` ${id}  ${stateIcon[issue.state]}  ${theme.bold(issue.title)}`,
    theme.fg("dim", ` ${issue.author}${labels}`),
  ];
};

// Takes over Pi's whole window until Esc.
export const showIssue = (
  ctx: ExtensionContext,
  number: number,
  load: () => Promise<IssueDetail>,
  epic: () => EpicView | undefined,
  agent: IssueAgent,
  notices: () => Notice[] = () => [],
): Promise<void> =>
  ctx.ui.custom<void>(
    (tui, theme, _keybindings, done) => {
      let issue: IssueDetail | undefined;
      let failure: string | undefined;
      let cached: { width: number; body: string[]; comments: string[] } | undefined;
      let length = 0;
      let top = 0;
      let pr: number | undefined;
      let inSession = false;
      const attached = () => agent.phase() !== undefined;
      const viewport = () => Math.max(1, tui.terminal.rows - CHROME_ROWS - (attached() ? 1 : 0));
      const clamp = (to: number) => Math.max(0, Math.min(to, length - viewport()));
      const keys: [KeyId, () => number][] = [
        [Key.up, () => top - 1],
        [Key.down, () => top + 1],
        [Key.pageUp, () => top - viewport()],
        [Key.pageDown, () => top + viewport()],
        [Key.home, () => 0],
        [Key.end, () => length],
      ];

      const loadPullRequest = () => {
        if (!attached()) { return; }
        agent.pullRequest().then(
          found => {
            pr = found;
            tui.requestRender();
          },
          () => undefined,
        );
      };
      loadPullRequest();
      const stopListening = agent.onChange(() => {
        loadPullRequest();
        tui.requestRender();
      });
      const close = () => {
        stopListening();
        done();
      };

      // Enter goes into the attached agent's session; with none, the dispatch key starts one.
      const agentKey = (data: string): boolean => {
        if (matchesKey(data, Key.enter) && attached()) {
          inSession = true;
          void agent.open().finally(() => {
            inSession = false;
            tui.requestRender();
          });
          return true;
        }
        if (data === DISPATCH_KEY && !attached()) {
          agent.dispatch();
          return true;
        }
        return false;
      };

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
        if (cached?.width !== width) { cached = { width, ...content(issue, theme, width) }; }
        const children = epic();
        return [...noticeLines(notices(), theme, width), ...cached.body, ...(children ? subIssueLines(children, theme, width) : []), ...cached.comments];
      };

      return {
        invalidate() {
          cached = undefined;
        },
        handleInput(data: string) {
          if (inSession) { return; }
          if (matchesKey(data, Key.escape)) {
            close();
            return;
          }
          if (agentKey(data)) { return; }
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
          const phase = agent.phase();
          const prText = pr === undefined ? "" : ` · PR #${pr}`;
          const agentRow = phase === undefined ? [] : [` agent · ${phase}${prText}`];
          const action = phase === undefined ? `${DISPATCH_KEY} agent` : "Enter agent session";
          return [
            title,
            byline,
            ...agentRow,
            rule(theme, width),
            ...shown,
            ...Array.from({ length: viewport() - shown.length }, () => ""),
            theme.fg("dim", ` ↑↓ PgUp PgDn scroll · ${action} · Esc back · ${position}`),
          ]
            .slice(0, tui.terminal.rows)
            .map(line => truncateToWidth(line, width));
        },
      };
    },
    { overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } },
  );
