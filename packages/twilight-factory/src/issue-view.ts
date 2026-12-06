import { type ExtensionContext, getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Key, type KeyId, Markdown, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { IssueDetail } from "twilight-gh";
import { type Approvals, approvalPanel, issueApprovals } from "./approval-view.js";
import { type IssueMarks, noMarks } from "./issue-marks.js";
import { issueIcon, type Notice } from "./issue-rows.js";
import type { EmbeddedAgent } from "./subagents.js";
import type { IssueStatus } from "./pane-issues.js";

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
  // The run id while the agent is at work; the drilldown shows that run below the issue (#493).
  active: () => string | undefined;
  embed: (id: string, screen: { rows: () => number; requestRender: () => void; theme: Theme }) => Promise<EmbeddedAgent>;
  onChange: (listener: () => void) => () => void;
}

const rule = (theme: Theme, width: number) => theme.fg("borderMuted", "─".repeat(width));

// The issue's pane row, read on every render, so the icons follow agents as they start and stop.
export interface IssueView {
  issue: IssueStatus;
  marks: IssueMarks;
}

const subIssueLines = ({ issue, marks }: IssueView, theme: Theme, width: number): string[] => {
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
      return ` ${id}  ${issueIcon(sub, marks, theme)}  ${title}`;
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

// The issue machine's icon, the same as on the pane row. With no row, GitHub's state alone.
const heading = (issue: IssueDetail, row: IssueView | undefined, theme: Theme): [string, string] => {
  const labels = issue.labels.length > 0 ? ` · ${issue.labels.join(", ")}` : "";
  const id = theme.fg("dim", `#${issue.number}`);
  const icon = row ? issueIcon(row.issue, row.marks, theme) : issueIcon(issue, noMarks(), theme);
  return [
    ` ${id}  ${icon}  ${theme.bold(issue.title)}`,
    theme.fg("dim", ` ${issue.author}${labels}`),
  ];
};

// Takes over Pi's whole window until Esc.
export const showIssue = (
  ctx: ExtensionContext,
  number: number,
  load: () => Promise<IssueDetail>,
  row: () => IssueView | undefined,
  notices: () => Notice[],
  agent: IssueAgent,
  approvals: Approvals = issueApprovals(ctx, number),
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
      // A draft waiting on Kevin's approval for this issue, which he can review and answer here (#519).
      const approval = approvalPanel(approvals, { theme, requestRender: () => tui.requestRender(), inSession: on => { inSession = on; } });
      const attached = () => agent.phase() !== undefined;
      // With an active agent the screen splits: the issue on top, the agent's run in the bottom half.
      let embedded: { id: string; pane?: EmbeddedAgent } | undefined;
      const paneRows = () => (embedded?.pane ? Math.floor(tui.terminal.rows / 2) : 0);
      const closePane = () => {
        embedded?.pane?.close();
        embedded = undefined;
      };
      const followAgent = () => {
        const id = agent.active();
        if (id === embedded?.id) { return; }
        closePane();
        if (id === undefined) { return; }
        const current = { id } as { id: string; pane?: EmbeddedAgent };
        embedded = current;
        agent.embed(id, { rows: paneRows, requestRender: () => tui.requestRender(), theme }).then(
          pane => {
            if (embedded !== current) {
              pane.close();
              return;
            }
            current.pane = pane;
            tui.requestRender();
          },
          // The issue keeps the whole screen; Enter still opens the agent.
          () => undefined,
        );
      };
      const viewport = () => Math.max(1, tui.terminal.rows - paneRows() - CHROME_ROWS - (attached() ? 1 : 0) - approval.rows().length);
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
        closePane();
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
        const view = row();
        const children = view?.issue.subIssues?.length ? subIssueLines(view, theme, width) : [];
        return [...noticeLines(notices(), theme, width), ...approval.lines(width), ...cached.body, ...children, ...cached.comments];
      };

      return {
        invalidate() {
          cached = undefined;
          approval.invalidate();
        },
        handleInput(data: string) {
          if (inSession) { return; }
          if (matchesKey(data, Key.escape) && !approval.confirming()) {
            close();
            return;
          }
          if (approval.key(data) || agentKey(data)) { return; }
          const scroll = keys.find(([key]) => matchesKey(data, key))?.[1];
          if (scroll) {
            top = clamp(scroll());
            tui.requestRender();
          }
        },
        render(width: number) {
          followAgent();
          const all = lines(width);
          ({ length } = all);
          top = clamp(top);
          const shown = all.slice(top, top + viewport());
          const [title, byline] = issue === undefined ? [theme.fg("dim", ` #${number}`), ""] : heading(issue, row(), theme);
          const position = `${Math.min(top + viewport(), length)}/${length}`;
          const phase = agent.phase();
          const prText = pr === undefined ? "" : ` · PR #${pr}`;
          const agentRow = phase === undefined ? [] : [` agent · ${phase}${prText}`];
          const action = approval.hint() + (phase === undefined ? `${DISPATCH_KEY} agent` : "Enter agent session");
          return [
            title,
            byline,
            ...agentRow,
            ...approval.rows(),
            rule(theme, width),
            ...shown,
            ...Array.from({ length: viewport() - shown.length }, () => ""),
            theme.fg("dim", ` ↑↓ PgUp PgDn scroll · ${action} · Esc back · ${position}`),
            ...(embedded?.pane?.render(width) ?? []),
          ]
            .slice(0, tui.terminal.rows)
            .map(line => truncateToWidth(line, width));
        },
      };
    },
    { overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } },
  );
