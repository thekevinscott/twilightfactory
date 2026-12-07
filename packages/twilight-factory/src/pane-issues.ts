import * as gh from "twilight-gh";

type Octokit = ReturnType<typeof gh.client>;

// The pane's issue rows and tf's notes: tf's own reads, kept out of twilight-gh (#1158).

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
  issue.labels.some(label => (typeof label === "string" ? label : label.name) === gh.ICEBOX_LABEL);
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

const openList = (github: Octokit, repo: string) => github.rest.issues.listForRepo({ ...split(repo), state: "open", per_page: 100 });
const closedList = (github: Octokit, repo: string) =>
  github.rest.issues.listForRepo({ ...split(repo), state: "closed", sort: "updated", direction: "desc", per_page: CLOSED_SCANNED });

// One issue's row in the open or the recently closed list.
export const listedIssue = async (github: Octokit, repo: string, number: number): Promise<ApiIssue | undefined> => {
  const lists = await Promise.all([openList, closedList].map(list => list(github, repo).then(({ data }) => data, () => [])));
  return lists.flat().find(issue => issue.number === number);
};

// The issue list carries each epic's sub-issue counts, so only epics cost a request.
export const paneIssues = async (github: Octokit, repo: string): Promise<IssueStatus[]> => {
  const open = await openList(github, repo);
  const issues = await Promise.all(
    open.data.filter(issue => shown(issue) && issue.closed_at === null).map(issue => withSubIssues(github, repo, issue)),
  );
  const nested = new Set(issues.flatMap(issue => issue.subIssues ?? []).map(sub => sub.number));
  return issues.filter(issue => !nested.has(issue.number));
};

// Not shown in the pane; kept for an old-issues view (#275), and read by the loop so `tf issue` finds an issue that just closed (#1391).
export const closedIssues = async (github: Octokit, repo: string): Promise<IssueStatus[]> => {
  const closed = await closedList(github, repo);
  return closed.data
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

export const tfNotes = async (github: Octokit, repo: string): Promise<TfNote[]> => {
  const { data } = await github.rest.issues.listCommentsForRepo({ ...split(repo), sort: "created", direction: "desc", per_page: 100 });
  return data.flatMap(({ issue_url: url, body = "", created_at: at }) => {
    const lines = body.split(/\r?\n/).map(line => line.trim());
    return lines.some(line => TF_MARKER.test(line)) ? [{ number: Number(url.split("/").at(-1)), text: lines.find(Boolean) ?? "", at }] : [];
  });
};
