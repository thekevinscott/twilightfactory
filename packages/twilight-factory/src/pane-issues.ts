import { setTimeout as sleep } from 'node:timers/promises';
import * as gh from 'twilight-gh';
import { storedSubIssues } from './issue-files.js';

type Octokit = ReturnType<typeof gh.client>;

// The pane's issue rows and tf's notes (#1158).

export interface IssueStatus {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  stateReason?: string; // GitHub's: `completed`, `not_planned`, ...
  progress?: { done: number; total: number };
  subIssues?: IssueStatus[];
  // An open issue blocks it, so tf's issue machine leaves it waiting (#2165).
  blocked?: true;
  // The open issues that block it, which the pane nests it under (#2170).
  blockedBy?: number[];
  // Labeled icebox, so the pane leaves it out and the issue board shows it in its own column (#2689).
  iceboxed?: true;
}

const CLOSED_SHOWN = 5;
// GitHub can't sort by close time, and the issues endpoint returns pull requests too, so read a wide margin and sort those.
const CLOSED_SCANNED = 100;

type ApiIssue = gh.ListedIssue;

// GitHub's summary counts only open blockers.
const blockedBy = (issue: ApiIssue) => (issue as { issue_dependencies_summary?: { blocked_by?: number } }).issue_dependencies_summary?.blocked_by ?? 0;

const issueStatus = (issue: ApiIssue): IssueStatus => ({
  number: issue.number,
  title: issue.title,
  url: issue.html_url,
  state: issue.closed_at === null ? 'open' : 'closed',
  stateReason: issue.state_reason ?? undefined,
  ...(issue.closed_at === null && blockedBy(issue) > 0 ? { blocked: true as const } : {}),
});
const iceboxed = (issue: ApiIssue): boolean => issue.labels.some(label => (typeof label === 'string' ? label : label.name) === gh.ICEBOX_LABEL);
const shown = (issue: ApiIssue): boolean => !(issue.pull_request || iceboxed(issue));

// Each issue's open blockers, from gh's issue events (#2183): undefined where none has named them.
export type Blockers = (issue: number) => number[] | undefined;

const openBlockers = (issue: ApiIssue, blockers: Blockers): Pick<IssueStatus, 'blockedBy'> => {
  const named = blockedBy(issue) === 0 ? undefined : blockers(issue.number);
  return named === undefined ? {} : { blockedBy: named };
};

const withSubIssues = async (cwd: string, issue: ApiIssue, open: Map<number, ApiIssue>, blockers: Blockers, iced: Set<number>): Promise<IssueStatus> => {
  const summary = issue.sub_issues_summary;
  const marked = (status: IssueStatus): IssueStatus => (iced.has(status.number) ? { ...status, iceboxed: true } : status);
  const blocked = openBlockers(issue, blockers);
  if (!summary?.total) {
    return { ...marked(issueStatus(issue)), ...blocked };
  }
  // An open sub-issue GitHub's open list holds comes from there, with its blockers.
  const subIssues = (await storedSubIssues(cwd, issue.number)).map(sub => {
    const listed = open.get(sub.number);
    return marked(listed ? issueStatus(listed) : sub);
  });
  return {
    ...marked(issueStatus(issue)),
    ...blocked,
    progress: { done: summary.completed, total: summary.total },
    subIssues,
  };
};

const STARTUP_S = 60;
const FILL_WAIT_MS = 5000;
const FILL_POLL_MS = 200;

const unfilled = ({ progress, subIssues = [] }: IssueStatus) => progress !== undefined && subIssues.length < progress.total;

const openList = (github: Octokit, repo: string) => gh.openIssueList(github, repo);
const closedList = (github: Octokit, repo: string) => gh.closedIssueList(github, repo, CLOSED_SCANNED);

// One issue's row in the open or the recently closed list.
export const listedIssue = async (github: Octokit, repo: string, number: number): Promise<ApiIssue | undefined> => {
  const lists = await Promise.all([openList, closedList].map(list => list(github, repo).catch(() => [])));
  return lists.flat().find(issue => issue.number === number);
};

// The pane's open issues and, apart, the iceboxed ones the issue board shows (#2689). One read of the open list
// carries each epic's sub-issue counts; the sub-issues come from tf's copy of the issues (#3399). A sub-issue shows only under its epic.
export const openIssues = async (github: Octokit, repo: string, cwd: string, blockers: Blockers = () => undefined) => {
  const open = (await openList(github, repo)).filter(issue => !issue.pull_request && issue.closed_at === null);
  const byNumber = new Map(open.map(issue => [issue.number, issue]));
  const iced = new Set(open.filter(iceboxed).map(({ number }) => number));
  const statuses = (picked: ApiIssue[]) => Promise.all(picked.map(issue => withSubIssues(cwd, issue, byNumber, blockers, iced)));
  const read = () => Promise.all([statuses(open.filter(shown)), statuses(open.filter(iceboxed))]);
  // Just after the loop starts, the copy may not hold an epic's sub-issues yet, which would list them at the top level.
  const until = Date.now() + FILL_WAIT_MS;
  let [listed, parked] = await read();
  while (process.uptime() < STARTUP_S && Date.now() < until && [...listed, ...parked].some(unfilled)) {
    await sleep(FILL_POLL_MS);
    [listed, parked] = await read();
  }
  const nested = new Set([...listed, ...parked].flatMap(issue => issue.subIssues ?? []).map(sub => sub.number));
  const top = (issues: IssueStatus[]) => issues.filter(issue => !nested.has(issue.number));
  return { issues: top(listed), iceboxed: top(parked) };
};

export const paneIssues = async (github: Octokit, repo: string, cwd: string, blockers: Blockers = () => undefined): Promise<IssueStatus[]> =>
  (await openIssues(github, repo, cwd, blockers)).issues;

// Not shown in the pane; kept for an old-issues view (#275), and read by the loop so `tf issue` finds an issue that just closed (#1391).
export const closedIssues = async (github: Octokit, repo: string): Promise<IssueStatus[]> => {
  const closed = await closedList(github, repo);
  return closed
    .filter(issue => shown(issue) && issue.closed_at !== null)
    .sort((a, b) => Date.parse(b.closed_at!) - Date.parse(a.closed_at!))
    .slice(0, CLOSED_SHOWN)
    .map(issueStatus);
};

export interface TfNote {
  number: number;
  text: string;
  at: string;
}

// tf marks each comment it writes with a `<!-- tf:... -->` line. One read of the repository's newest comments
// covers every issue and pull request; a note older than the newest 100 comments is not shown.
const TF_MARKER = /^<!-- tf:.*-->$/;

export const tfNotes = async (github: Octokit, repo: string): Promise<TfNote[]> =>
  (await gh.recentRepoComments(github, repo)).flatMap(({ issue_url: url, body = '', created_at: at }) => {
    const lines = body.split(/\r?\n/).map(line => line.trim());
    return lines.some(line => TF_MARKER.test(line)) ? [{ number: Number(url.split('/').at(-1)), text: lines.find(Boolean) ?? '', at }] : [];
  });
