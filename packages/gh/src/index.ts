import type { Octokit } from "@octokit/rest";

// Conventions tf sets up in every repo.
export const WORKFLOW = "tests.yml";
// Agents check their pull requests with this one; tests.yml runs only on main and on fixes for a red main.
export const PR_WORKFLOW = "pr-tests.yml";
export const RED_LABEL = "red";

export type Kind = "plain" | "measured";

export interface Run {
  id: number;
  status: string;
  conclusion: string;
  createdAt: string;
  headSha: string;
  displayTitle: string;
  url: string;
}

export const runKind = (run: Pick<Run, "displayTitle">): Kind => (run.displayTitle.includes("(measured)") ? "measured" : "plain");

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

// The workflow sets `run-name: Tests (${{ inputs.kind }})`, so the kind shows in the title.
const runs = async (github: Octokit, repo: string, perPage: number, branch = "main", workflow = WORKFLOW): Promise<Run[]> => {
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...split(repo),
    workflow_id: workflow,
    branch,
    per_page: perPage,
  });
  return data.workflow_runs.map(run => ({
    id: run.id,
    status: run.status ?? "",
    conclusion: run.conclusion ?? "",
    createdAt: run.created_at,
    headSha: run.head_sha,
    displayTitle: run.display_title,
    url: run.html_url,
  }));
};

// GitHub reports a job that hit `timeout-minutes` as cancelled, same as a manual cancel; only this annotation tells them apart.
const TIMEOUT_ANNOTATION = "The job has exceeded the maximum execution time";

const hitTimeout = async (github: Octokit, repo: string, runId: number): Promise<boolean> => {
  const { data } = await github.rest.actions.listJobsForWorkflowRun({ ...split(repo), run_id: runId, per_page: 100 });
  const cancelled = data.jobs.filter(job => job.conclusion === "cancelled");
  for (const job of cancelled) {
    const annotations = await github.rest.checks.listAnnotations({ ...split(repo), check_run_id: job.id, per_page: 100 });
    if (annotations.data.some(annotation => annotation.message?.startsWith(TIMEOUT_ANNOTATION))) {
      return true;
    }
  }
  return false;
};

const settle = async (github: Octokit, repo: string, run: Run): Promise<Run> =>
  run.status === "completed" && run.conclusion === "cancelled" && (await hitTimeout(github, repo, run.id))
    ? { ...run, conclusion: "timed_out" }
    : run;

const isRed = (run: Run) => run.status === "completed" && (run.conclusion === "failure" || run.conclusion === "timed_out");

// Cancelled, skipped and similar runs never finished testing, so tf acts as if they never happened.
const tested = (run: Run) => run.status !== "completed" || run.conclusion === "success" || isRed(run);

const newest = async (github: Octokit, repo: string, keep: (run: Run) => boolean, title = "", branch = "main", workflow = WORKFLOW): Promise<Run | null> => {
  const listedRuns = await runs(github, repo, 100, branch, workflow);
  for (const listed of listedRuns) {
    if (!listed.displayTitle.includes(title)) {
      continue;
    }
    const run = await settle(github, repo, listed);
    if (keep(run)) {
      return run;
    }
  }
  return null;
};

export const recentRuns = async (github: Octokit, repo: string, count = 10): Promise<Run[]> => {
  const listedRuns = await runs(github, repo, count);
  const settled: Run[] = [];
  for (const run of listedRuns) {
    settled.push(await settle(github, repo, run));
  }
  return settled;
};

export const lastRun = (github: Octokit, repo: string): Promise<Run | null> => newest(github, repo, tested);

export const lastCompletedRun = (github: Octokit, repo: string): Promise<Run | null> =>
  newest(github, repo, run => run.status === "completed" && tested(run));

// A day holds at most 24 plain runs, so the last measured run is within the newest 100.
export const lastMeasuredRun = (github: Octokit, repo: string): Promise<Run | null> =>
  newest(github, repo, tested, "(measured)");

export const lastBranchRun = (github: Octokit, repo: string, branch: string, workflow = WORKFLOW): Promise<Run | null> =>
  newest(github, repo, tested, "", branch, workflow);

export interface FixPullRequest {
  number: number;
  branch: string;
  headSha: string;
  merged: boolean;
}

const fixPullRequestsQuery = `query FixPullRequests($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      closedByPullRequestsReferences(first: 50, includeClosedPrs: true) { nodes { number headRefName headRefOid merged closed } }
    }
  }
}`;

interface FixNode {
  number: number;
  headRefName: string;
  headRefOid: string;
  merged: boolean;
  closed: boolean;
}

// The newest open or merged pull request that closes one of the issues; one closed unmerged counts as none.
export const fixPullRequest = async (github: Octokit, repo: string, issues: number[]): Promise<FixPullRequest | null> => {
  let found: FixPullRequest | null = null;
  for (const number of issues) {
    const result = await github.graphql<{
      repository: { issue: { closedByPullRequestsReferences: { nodes: FixNode[] } } | null };
    }>(fixPullRequestsQuery, { ...split(repo), number });
    const nodes = result.repository.issue?.closedByPullRequestsReferences.nodes ?? [];
    for (const node of nodes) {
      if ((node.closed && !node.merged) || (found && found.number > node.number)) { continue; }
      found = { number: node.number, branch: node.headRefName, headSha: node.headRefOid, merged: node.merged };
    }
  }
  return found;
};

export const commentOnIssue = async (github: Octokit, repo: string, number: number, body: string): Promise<void> => {
  await github.rest.issues.createComment({ ...split(repo), issue_number: number, body });
};

// Bodies of the issue's first 100 comments, oldest first.
export const issueComments = async (github: Octokit, repo: string, number: number): Promise<string[]> => {
  const { data } = await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 });
  return data.map(comment => comment.body ?? "");
};

export const head = async (github: Octokit, repo: string): Promise<string> =>
  (await github.rest.repos.getCommit({ ...split(repo), ref: "HEAD" })).data.sha;

export const openRedIssues = async (github: Octokit, repo: string): Promise<number[]> => {
  const { data } = await github.rest.issues.listForRepo({ ...split(repo), labels: RED_LABEL, state: "open", per_page: 100 });
  return data.filter(issue => !issue.pull_request).map(issue => issue.number);
};

export const openRedIssue = async (github: Octokit, repo: string): Promise<boolean> =>
  (await openRedIssues(github, repo)).length > 0;

const closingIssuesQuery = `query ClosingIssues($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { closingIssuesReferences(first: 50) { nodes { number } } }
  }
}`;

// GitHub's closing references: the issues the pull request closes when it merges.
export const closingIssues = async (github: Octokit, repo: string, number: number): Promise<number[]> => {
  const result = await github.graphql<{
    repository: { pullRequest: { closingIssuesReferences: { nodes: { number: number }[] } } | null };
  }>(closingIssuesQuery, { ...split(repo), number });
  return result.repository.pullRequest?.closingIssuesReferences.nodes.map(issue => issue.number) ?? [];
};

// "Main is green" judges a pull request with this label by its own tests.yml run rather than main's.
export const RUN_CI_LABEL = "run-ci";

// A pull request that closes an open red issue fixes main, so it opts into its own run.
// Reconciled on every refresh rather than on open, so a fix opened while tf was down still gets the label.
// `red` is the list the state read already fetched; with none known there is nothing to label.
export const labelRedFixes = async (github: Octokit, repo: string, red: number[]): Promise<number[]> => {
  if (red.length === 0) { return []; }
  const { data } = await github.rest.pulls.list({ ...split(repo), state: "open", per_page: 100 });
  const labeled: number[] = [];
  for (const { number, labels } of data) {
    if (labels.some(label => label.name === RUN_CI_LABEL)) { continue; }
    const closes = await closingIssues(github, repo, number);
    if (closes.some(issue => red.includes(issue))) {
      await github.rest.issues.addLabels({ ...split(repo), issue_number: number, labels: [RUN_CI_LABEL] });
      labeled.push(number);
    }
  }
  return labeled;
};

export interface PullRequestDetail {
  number: number;
  title: string;
  body: string;
  closes: number[];
}

// One query for every pull request, aliased by number, rather than a round trip each.
export const pullRequestDetails = async (github: Octokit, repo: string, numbers: number[]): Promise<PullRequestDetail[]> => {
  if (numbers.length === 0) { return []; }
  const fields = numbers.map(
    number => `pr${number}: pullRequest(number: ${number}) { number title body closingIssuesReferences(first: 50) { nodes { number } } }`,
  );
  type Node = { number: number; title: string; body: string; closingIssuesReferences: { nodes: { number: number }[] } } | null;
  const result = await github.graphql<{ repository: Record<string, Node> }>(
    `query PullRequestDetails($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields.join(" ")} } }`,
    split(repo),
  );
  return Object.values(result.repository)
    .filter((node): node is NonNullable<Node> => node !== null)
    .map(node => ({ number: node.number, title: node.title, body: node.body, closes: node.closingIssuesReferences.nodes.map(issue => issue.number) }));
};

export const startRun = async (github: Octokit, repo: string, kind: Kind): Promise<void> => {
  await github.rest.actions.createWorkflowDispatch({ ...split(repo), workflow_id: WORKFLOW, ref: "main", inputs: { kind } });
};

export const fileIssue = async (github: Octokit, repo: string, run: Run): Promise<void> => {
  await github.rest.issues.create({
    ...split(repo),
    labels: [RED_LABEL],
    title: `main is red at ${run.headSha.slice(0, 7)}`,
    body: `${run.displayTitle} failed: ${run.url}`,
  });
};

export interface IssueStatus {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed";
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

// The fixer confirms with the kind of run that went red, so a speed or memory failure is re-measured.
export const confirmFix = async (github: Octokit, repo: string): Promise<Kind> => {
  const red = await newest(github, repo, isRed);
  if (red === null) {
    throw new Error(`no red run of ${WORKFLOW} on main in ${repo}`);
  }
  const kind = runKind(red);
  await startRun(github, repo, kind);
  return kind;
};
export * from "./client.js";
export * from "./events.js";
export * from "./pull-requests.js";
export * from "./summaries.js";
export * from "./app.js";
export * from "./releases.js";
export * from "./jobs.js";
