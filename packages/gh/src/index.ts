import type { Octokit } from "@octokit/rest";
import { type Kind, RED_LABEL, type Run, WORKFLOW } from "./runs.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export const commentOnIssue = async (github: Octokit, repo: string, number: number, body: string): Promise<void> => {
  await github.rest.issues.createComment({ ...split(repo), issue_number: number, body });
};

export const issueComments = async (github: Octokit, repo: string, number: number): Promise<string[]> =>
  (await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 })).data.map(({ body }) => body ?? "");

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

export interface MergedPullRequest {
  number: number;
  body: string;
  url: string;
  mergedAt: string;
  // changeType as GitHub gives it: ADDED, MODIFIED, DELETED, RENAMED, COPIED or CHANGED. A rename's old path is not given.
  files: { path: string; changeType: string }[];
}

const mergedPullRequestsQuery = `query MergedPullRequests($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: MERGED, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { number body url mergedAt files(first: 100) { nodes { path changeType } } }
    }
  }
}`;

// The 100 most recently updated merged pull requests with their files, in one call where REST takes one each.
export const mergedPullRequests = async (github: Octokit, repo: string): Promise<MergedPullRequest[]> => {
  type Node = Omit<MergedPullRequest, "files"> & { files: { nodes: MergedPullRequest["files"] } | null };
  const result = await github.graphql<{ repository: { pullRequests: { nodes: Node[] } } }>(mergedPullRequestsQuery, split(repo));
  return result.repository.pullRequests.nodes.map(({ number, body, url, mergedAt, files }) => ({ number, body, url, mergedAt, files: files?.nodes ?? [] }));
};

// The last 100 comments' bodies on each pull request, in one call.
export const pullRequestComments = async (github: Octokit, repo: string, numbers: number[]): Promise<Map<number, string[]>> => {
  if (numbers.length === 0) { return new Map(); }
  const fields = numbers.map(number => `pr${number}: pullRequest(number: ${number}) { number comments(last: 100) { nodes { body } } }`);
  type Node = { number: number; comments: { nodes: { body: string }[] } } | null;
  const result = await github.graphql<{ repository: Record<string, Node> }>(
    `query PullRequestComments($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields.join(" ")} } }`,
    split(repo),
  );
  return new Map(Object.values(result.repository)
    .filter((node): node is NonNullable<Node> => node !== null)
    .map(node => [node.number, node.comments.nodes.map(({ body }) => body)]));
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

export {
  type Kind,
  lastBranchRun,
  lastCompletedRun,
  openRedIssues,
  PR_WORKFLOW,
  RED_LABEL,
  type Run,
  recentRuns,
  runKind,
  WORKFLOW,
} from "./runs.js";
export * from "./client.js";
export * from "./events.js";
export * from "./gh.js";
export * from "./pull-requests.js";
export * from "./summaries.js";
export * from "./app.js";
export * from "./releases.js";
export * from "./jobs.js";
export * from "./fix-pull-requests.js";
export * from "./statuses.js";
export * from "./agent.js";
export * from "./epics.js";
export * from "./issues.js";
export * from "./fix.js";
export * from "./flake.js";
export * from "./approvals.js";
export * from "./subscriptions.js";
export * from "./webhook-server.js";
