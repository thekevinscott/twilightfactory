import type { Octokit } from "@octokit/rest";
import { openPullRequests } from "./open-pull-requests.js";
import { type Kind, RED_LABEL, RUN_CI_LABEL, type Run, WORKFLOW } from "./runs.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export const commentOnIssue = async (github: Octokit, repo: string, number: number, body: string): Promise<void> => {
  await github.rest.issues.createComment({ ...split(repo), issue_number: number, body });
};

export const issueComments = async (github: Octokit, repo: string, number: number): Promise<string[]> =>
  (await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 })).data.map(({ body }) => body ?? "");

// The same read as `issueComments`, so a held client answers it from that one.
export const authoredIssueComments = async (github: Octokit, repo: string, number: number): Promise<{ author: string; createdAt: string; body: string }[]> =>
  (await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 })).data.map(comment => ({
    author: comment.user?.login ?? "",
    createdAt: comment.created_at,
    body: comment.body ?? "",
  }));

export const datedIssueComments = async (github: Octokit, repo: string, number: number): Promise<{ body: string; createdAt: string }[]> =>
  (await github.paginate(github.rest.issues.listComments, { ...split(repo), issue_number: number, per_page: 100 })).map(comment => ({
    body: comment.body ?? "",
    createdAt: comment.created_at,
  }));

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


// A pull request that closes an open red issue fixes main, so it opts into its own run.
// Reconciled on every refresh rather than on open, so a fix opened while tf was down still gets the label.
// `red` is the list the state read already fetched; with none known there is nothing to label.
export const labelRedFixes = async (github: Octokit, repo: string, red: number[]): Promise<number[]> => {
  if (red.length === 0) { return []; }
  const labeled: number[] = [];
  const open = await openPullRequests(github, repo);
  for (const { number, labels, closes } of open) {
    if (labels.includes(RUN_CI_LABEL)) { continue; }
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
  headSha: string;
  labels: string[];
  conflicted: boolean;
  // Since when GitHub has blocked it with auto-merge on and its required checks passing; unset when it isn't (#1274).
  blockedSince?: string;
}

interface CheckContext {
  __typename?: string;
  conclusion?: string | null;
  completedAt?: string | null;
  state?: string;
  createdAt?: string;
  isRequired?: boolean;
}

interface BlockFields {
  isDraft?: boolean;
  mergeStateStatus?: string;
  autoMergeRequest?: { enabledAt?: string | null } | null;
  commits?: { nodes: { commit: { committedDate?: string; statusCheckRollup?: { contexts: { nodes: CheckContext[] } } | null } }[] };
}

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const passed = ({ __typename, conclusion, state }: CheckContext) => PASSED.has((__typename === "StatusContext" ? state : conclusion) ?? "");
const checkedAt = ({ __typename, completedAt, createdAt }: CheckContext) => (__typename === "StatusContext" ? createdAt : completedAt) ?? undefined;

const blockedSince = ({ isDraft, mergeStateStatus, autoMergeRequest, commits }: BlockFields) => {
  const enabledAt = autoMergeRequest?.enabledAt;
  if (isDraft || mergeStateStatus !== "BLOCKED" || !enabledAt) { return; }
  const head = commits?.nodes[0]?.commit;
  const required = (head?.statusCheckRollup?.contexts.nodes ?? []).filter(({ isRequired }) => isRequired);
  if (!required.every(passed)) { return; }
  const times = [enabledAt, head?.committedDate, ...required.map(checkedAt)].filter((at): at is string => typeof at === "string");
  return times.toSorted((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
};

// <FLAG:2> Ten minutes: GitHub takes a minute or two to settle a merge state after a check finishes, so a shorter wait flickers.
export const STUCK_AFTER_MS = 10 * 60_000;

export const isStuck = ({ blockedSince: since }: PullRequestDetail, now = Date.now()) =>
  since !== undefined && now - Date.parse(since) >= STUCK_AFTER_MS;

const blockFields = (number: number) =>
  `isDraft mergeStateStatus autoMergeRequest { enabledAt } commits(last: 1) { nodes { commit { committedDate statusCheckRollup { contexts(first: 100) { nodes { __typename ... on CheckRun { conclusion completedAt isRequired(pullRequestNumber: ${number}) } ... on StatusContext { state createdAt isRequired(pullRequestNumber: ${number}) } } } } } } }`;

// One query for every pull request, aliased by number, rather than a round trip each.
export const pullRequestDetails = async (github: Octokit, repo: string, numbers: number[]): Promise<PullRequestDetail[]> => {
  if (numbers.length === 0) { return []; }
  const fields = numbers.map(
    number => `pr${number}: pullRequest(number: ${number}) { number title body headRefOid mergeable ${blockFields(number)} labels(first: 20) { nodes { name } } closingIssuesReferences(first: 50) { nodes { number } } }`,
  );
  type Node = (BlockFields & {
    number: number;
    title: string;
    body: string;
    headRefOid?: string;
    mergeable?: string;
    labels?: { nodes: { name: string }[] };
    closingIssuesReferences: { nodes: { number: number }[] };
  }) | null;
  const result = await github.graphql<{ repository: Record<string, Node> }>(
    `query PullRequestDetails($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields.join(" ")} } }`,
    split(repo),
  );
  return Object.values(result.repository)
    .filter((node): node is NonNullable<Node> => node !== null)
    .map(node => {
      const detail: PullRequestDetail = {
        number: node.number,
        title: node.title,
        body: node.body,
        closes: node.closingIssuesReferences.nodes.map(issue => issue.number),
        headSha: node.headRefOid ?? "",
        labels: node.labels?.nodes.map(({ name }) => name) ?? [],
        conflicted: node.mergeable === "CONFLICTING",
      };
      const since = blockedSince(node);
      if (since !== undefined) { detail.blockedSince = since; }
      return detail;
    });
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
  duration,
  headRun,
  isRed,
  type Kind,
  lastBranchRun,
  lastCompletedRun,
  openRedIssueBodies,
  openRedIssues,
  PR_WORKFLOW,
  RED_LABEL,
  RUN_CI_LABEL,
  type Run,
  recentRuns,
  runKind,
  WORKFLOW,
} from "./runs.js";
export * from "./client.js";
export * from "./request-path.js";
export * from "./events.js";
export * from "./gh.js";
export * from "./pull-requests.js";
export * from "./pull-request-reads.js";
export * from "./summaries.js";
export * from "./app.js";
export * from "./releases.js";
export * from "./jobs.js";
export * from "./fix-pull-requests.js";
export * from "./open-pull-requests.js";
export * from "./statuses.js";
export * from "./progress.js";
export * from "./agent.js";
export * from "./epics.js";
export * from "./issues.js";
export * from "./issue-lists.js";
export * from "./fix.js";
export * from "./flake.js";
export * from "./mark-ready.js";
export * from "./issue-pull-request.js";
export * from "./issue-pull-request-map.js";
export * from "./endpoint-cache.js";
export * from "./subscriptions.js";
export * from "./sign-in.js";
export * from "./waits-on.js";
export * from "./agent-prompts.js";
export type { Issue, IssueComment, LabeledIssue } from "./issue-watchers.js";
export type { PullRequestCheck, PullRequestHead, PullRequestRun } from "./pull-request-head-watchers.js";
export type { SubIssueChange } from "./sub-issues.js";
