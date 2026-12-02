import type { Octokit } from "@octokit/rest";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export interface IssueStatus {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed";
  stateReason?: string; // GitHub's: `completed`, `not_planned`, ...
  progress?: { done: number; total: number };
  subIssues?: IssueStatus[];
}

const CLOSED_SHOWN = 5;
const ICEBOX_LABEL = "icebox";
// GitHub can't sort by close time, and the issues endpoint returns pull requests too, so read a wide margin and sort those.
const CLOSED_SCANNED = 100;

type ApiIssue = Awaited<ReturnType<Octokit["rest"]["issues"]["listForRepo"]>>["data"][number];

const issueStatus = (issue: ApiIssue): IssueStatus => ({
  number: issue.number,
  title: issue.title,
  url: issue.html_url,
  state: issue.closed_at === null ? "open" : "closed",
  stateReason: issue.state_reason ?? undefined,
});
const iceboxed = (issue: ApiIssue): boolean =>
  issue.labels.some(label => (typeof label === "string" ? label : label.name) === ICEBOX_LABEL);
const shown = (issue: ApiIssue): boolean => !(issue.pull_request || iceboxed(issue));

const withSubIssues = async (github: Octokit, repo: string, issue: ApiIssue): Promise<IssueStatus> => {
  const summary = issue.sub_issues_summary;
  if (!summary?.total) { return issueStatus(issue); }
  const { data } = await github.rest.issues.listSubIssues({ ...split(repo), issue_number: issue.number, per_page: 100 });
  return {
    ...issueStatus(issue),
    progress: { done: summary.completed, total: summary.total },
    subIssues: data.map(issueStatus),
  };
};

// The issue list carries each epic's sub-issue counts, so only epics cost a request.
export const paneIssues = async (github: Octokit, repo: string): Promise<IssueStatus[]> => {
  const open = await github.rest.issues.listForRepo({ ...split(repo), state: "open", per_page: 100 });
  const issues = await Promise.all(
    open.data.filter(issue => shown(issue) && issue.closed_at === null).map(issue => withSubIssues(github, repo, issue)),
  );
  const nested = new Set(issues.flatMap(issue => issue.subIssues ?? []).map(sub => sub.number));
  return issues.filter(issue => !nested.has(issue.number));
};

// Not shown in the pane; kept for an old-issues view (#275).
export const closedIssues = async (github: Octokit, repo: string): Promise<IssueStatus[]> => {
  const closed = await github.rest.issues.listForRepo({ ...split(repo), state: "closed", sort: "updated", direction: "desc", per_page: CLOSED_SCANNED });
  return closed.data
    .filter(issue => shown(issue) && issue.closed_at !== null)
    .sort((a, b) => Date.parse(b.closed_at!) - Date.parse(a.closed_at!))
    .slice(0, CLOSED_SHOWN)
    .map(issueStatus);
};
