import { type ExtensionContext, getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { type ApprovalPullRequest, approvalPullRequests, approvePullRequest, client, NEEDS_APPROVAL, rejectPullRequest } from "twilight-gh";
import { githubRepo } from "./github-repo.js";
import { openPullRequestDiff } from "./review-view.js";
import { githubToken } from "./token.js";

// What the drilldown of an issue waiting on Kevin needs (#519): the drafts to approve, and his answer to one.
export interface Approvals {
  load: () => Promise<ApprovalPullRequest[]>;
  approve: (pr: ApprovalPullRequest) => Promise<void>;
  reject: (pr: ApprovalPullRequest) => Promise<void>;
  diff: (pr: ApprovalPullRequest) => Promise<void>;
}

export const issueApprovals = (ctx: ExtensionContext, issue: number): Approvals => {
  const github = async () => client(await githubToken(() => undefined));
  return {
    load: async () => approvalPullRequests(await github(), await githubRepo(ctx.cwd), issue),
    approve: async pr => approvePullRequest(await github(), pr.nodeId),
    reject: async pr => rejectPullRequest(await github(), await githubRepo(ctx.cwd), pr.number),
    diff: pr => openPullRequestDiff(ctx, pr.number, pr.files),
  };
};

const APPROVE_KEY = "y";
const REJECT_KEY = "n";
const DIFF_KEY = "d";

type Answer = "approve" | "reject";

const rule = (theme: Theme, width: number) => theme.fg("borderMuted", "─".repeat(width));

// The body's first line names what the approval is for, e.g. "changes the state machine".
const reason = ({ body }: ApprovalPullRequest) => {
  const [first = ""] = body.trimStart().split("\n");
  return first.slice(NEEDS_APPROVAL.length).replace(/^[\s:]+/, "").replace(/\.$/, "");
};

const summary = (pr: ApprovalPullRequest) => {
  const plus = pr.files.reduce((sum, file) => sum + file.additions, 0);
  const minus = pr.files.reduce((sum, file) => sum + file.deletions, 0);
  const files = pr.files.length === 1 ? "file" : "files";
  return `${pr.files.length} ${files} · +${plus} −${minus}`;
};

// The one line that says what Kevin must do, kept above the scrolling part.
const needsYou = (pr: ApprovalPullRequest, theme: Theme) => {
  const why = reason(pr);
  const suffix = why ? ` · ${why}` : "";
  return theme.fg("warning", ` Needs you: approve or reject PR #${pr.number}${suffix}`);
};

const confirmLine = (answer: Answer, pr: ApprovalPullRequest, theme: Theme) => {
  const [what, effect, key] =
    answer === "approve"
      ? ["Approve", "marks it ready, then auto-merge takes over", APPROVE_KEY]
      : ["Reject", "closes it with a comment", REJECT_KEY];
  return theme.fg("warning", ` ${what} PR #${pr.number}? ${effect}. ${key} again confirms, any other key cancels.`);
};

const fileLine = (theme: Theme, nameWidth: number) => (file: ApprovalPullRequest["files"][number]) => {
  const plus = theme.fg("toolDiffAdded", `+${file.additions}`);
  const minus = theme.fg("toolDiffRemoved", `−${file.deletions}`);
  return `   ${file.name.padEnd(nameWidth)}  ${plus} ${minus}`;
};

const otherLines = (others: ApprovalPullRequest[], theme: Theme) =>
  others.length === 0
    ? []
    : ["", ` ${theme.fg("dim", "Also waiting on you:")}`, ...others.map(other => `   PR #${other.number}  ${other.title}  ${theme.fg("dim", summary(other))}`)];

// The PR to approve at the top of the drilldown: its title, its summary from the body, its files. Others follow, smallest first.
const approvalLines = (prs: ApprovalPullRequest[], theme: Theme, width: number): string[] => {
  const [pr, ...others] = prs;
  if (pr === undefined) { return []; }
  const body = pr.body.trimStart().split("\n").slice(1).join("\n").trim();
  const nameWidth = Math.max(...pr.files.map(file => file.name.length));
  const number = theme.bold(`PR #${pr.number}`);
  return [
    ` ${number}  ${pr.title}  ${theme.fg("dim", summary(pr))}`,
    ...(body ? new Markdown(body, 1, 0, getMarkdownTheme()).render(width) : []),
    "",
    ...pr.files.map(fileLine(theme, nameWidth)),
    ...otherLines(others, theme),
    rule(theme, width),
  ];
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// The drilldown's approval part: loads the drafts once, then answers y, n and d. Screen-only state.
export const approvalPanel = (approvals: Approvals, screen: { theme: Theme; requestRender: () => void; inSession: (on: boolean) => void }) => {
  const { theme, requestRender } = screen;
  let waiting: ApprovalPullRequest[] = [];
  let confirming: Answer | undefined;
  let answered: string | undefined;
  let cache: { width: number; prs: ApprovalPullRequest[]; lines: string[] } | undefined;
  approvals.load().then(
    found => {
      waiting = found;
      requestRender();
    },
    // The issue shows as before; GitHub is asked again on the next open.
    () => undefined,
  );

  const answer = (action: Answer, pr: ApprovalPullRequest) => {
    answered = `${action === "approve" ? "Approving" : "Rejecting"} PR #${pr.number}…`;
    (action === "approve" ? approvals.approve(pr) : approvals.reject(pr)).then(
      () => {
        answered = action === "approve" ? `Approved PR #${pr.number}: it is ready, auto-merge takes over` : `Rejected PR #${pr.number}: closed`;
        waiting = waiting.filter(other => other.number !== pr.number);
        requestRender();
      },
      (error: unknown) => {
        answered = `PR #${pr.number}: ${message(error)}`;
        requestRender();
      },
    );
  };

  const confirm = (data: string, action: Answer, pr: ApprovalPullRequest) => {
    confirming = undefined;
    if (data === (action === "approve" ? APPROVE_KEY : REJECT_KEY)) { answer(action, pr); }
    requestRender();
  };

  const openDiff = (pr: ApprovalPullRequest) => {
    screen.inSession(true);
    void approvals.diff(pr).finally(() => {
      screen.inSession(false);
      requestRender();
    });
  };

  return {
    // The row under the issue's byline: what Kevin must do, the answer he is confirming, or how it went.
    rows: (): string[] => {
      const [pr] = waiting;
      if (confirming && pr) { return [confirmLine(confirming, pr, theme)]; }
      if (answered !== undefined) { return [theme.fg("dim", ` ${answered}`)]; }
      return pr ? [needsYou(pr, theme)] : [];
    },
    lines: (width: number): string[] => {
      if (cache?.width !== width || cache.prs !== waiting) { cache = { width, prs: waiting, lines: approvalLines(waiting, theme, width) }; }
      return cache.lines;
    },
    invalidate: () => {
      cache = undefined;
    },
    hint: () => (waiting.length > 0 ? `${APPROVE_KEY} approve · ${REJECT_KEY} reject · ${DIFF_KEY} diff · ` : ""),
    // While Kevin confirms, every key belongs here, Esc too.
    confirming: () => confirming !== undefined,
    // y and n ask first; the same key again answers, any other key cancels.
    key: (data: string): boolean => {
      const [pr] = waiting;
      if (pr === undefined) { return false; }
      if (confirming) {
        confirm(data, confirming, pr);
        return true;
      }
      if (data === APPROVE_KEY || data === REJECT_KEY) {
        confirming = data === APPROVE_KEY ? "approve" : "reject";
        answered = undefined;
        requestRender();
        return true;
      }
      if (data === DIFF_KEY) {
        openDiff(pr);
        return true;
      }
      return false;
    },
  };
};
