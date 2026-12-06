import type { Octokit } from "@octokit/rest";
import { NEEDS_APPROVAL } from "./approvals.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export interface FixPullRequest {
  number: number;
  branch: string;
  headSha: string;
  merged: boolean;
}

const fixPullRequestsQuery = `query FixPullRequests($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      labels(first: 50) { nodes { name } }
      closedByPullRequestsReferences(first: 50, includeClosedPrs: true) { nodes { number headRefName headRefOid merged closed isDraft body } }
      timelineItems(itemTypes: [CROSS_REFERENCED_EVENT], last: 100) { nodes { ... on CrossReferencedEvent { source { ... on PullRequest { number isDraft state body } } } } }
    }
  }
}`;

interface FixNode {
  number: number;
  headRefName: string;
  headRefOid: string;
  merged: boolean;
  closed: boolean;
  isDraft?: boolean;
  body?: string;
}

interface MentionNode {
  source?: { number?: number; isDraft?: boolean; state?: string; body?: string };
}

type FixIssue = {
  labels?: { nodes: { name: string }[] };
  closedByPullRequestsReferences: { nodes: FixNode[] };
  timelineItems?: { nodes: MentionNode[] };
} | null;

const fixIssues = async (github: Octokit, repo: string, issues: number[]): Promise<FixIssue[]> => {
  const found: FixIssue[] = [];
  for (const number of issues) {
    const result = await github.graphql<{ repository: { issue: FixIssue } }>(fixPullRequestsQuery, { ...split(repo), number });
    found.push(result.repository.issue);
  }
  return found;
};

const closingNodes = (issues: FixIssue[]) => issues.flatMap(issue => issue?.closedByPullRequestsReferences.nodes ?? []);

// The newest open or merged pull request that closes one of the issues; one closed unmerged counts as none.
export const fixPullRequest = async (github: Octokit, repo: string, issues: number[]): Promise<FixPullRequest | null> => {
  const nodes = closingNodes(await fixIssues(github, repo, issues));
  let found: FixPullRequest | null = null;
  for (const node of nodes) {
    if ((node.closed && !node.merged) || (found && found.number > node.number)) { continue; }
    found = { number: node.number, branch: node.headRefName, headSha: node.headRefOid, merged: node.merged };
  }
  return found;
};

export interface IssuePullRequest extends FixPullRequest {
  draft: boolean;
  url: string;
  closed: boolean;
}

const issuePullRequestsQuery = `query IssuePullRequests($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      closedByPullRequestsReferences(first: 50, includeClosedPrs: true) { nodes { number url headRefName headRefOid merged closed isDraft } }
    }
  }
}`;

export const ICEBOX_LABEL = "icebox";

// An iceboxed issue gets no new agent, though one already at work is left alone (#750).
export const iceboxed = async (github: Octokit, repo: string, issues: number[]): Promise<boolean> =>
  (await fixIssues(github, repo, issues)).some(issue => issue?.labels?.nodes.some(({ name }) => name === ICEBOX_LABEL));

// Every open or merged pull request that closes the issue, newest first; one closed unmerged counts as none unless
// `closed` asks for those too.
export const issuePullRequests = async (github: Octokit, repo: string, issue: number, { closed = false } = {}): Promise<IssuePullRequest[]> => {
  const result = await github.graphql<{
    repository: { issue: { closedByPullRequestsReferences: { nodes: (FixNode & { isDraft: boolean; url: string })[] } } | null };
  }>(issuePullRequestsQuery, { ...split(repo), number: issue });
  return (result.repository.issue?.closedByPullRequestsReferences.nodes ?? [])
    .filter(node => closed || node.merged || !node.closed)
    .map(node => ({ number: node.number, branch: node.headRefName, headSha: node.headRefOid, merged: node.merged, draft: node.isDraft, url: node.url, closed: node.closed }))
    .toSorted((a, b) => b.number - a.number);
};

// Comments first, so the pull request says why it closed.
export const closePullRequest = async (github: Octokit, repo: string, number: number, body: string): Promise<void> => {
  await github.rest.issues.createComment({ ...split(repo), issue_number: number, body });
  await github.rest.pulls.update({ ...split(repo), pull_number: number, state: "closed" });
};

interface Candidate { number?: number; open: boolean; isDraft?: boolean; body?: string }

const waitsOnKevin = (pr: Candidate) => pr.open && pr.isDraft === true && (pr.body ?? "").trimStart().startsWith(NEEDS_APPROVAL);

// An open draft that waits on Kevin's approval and closes or mentions one of the issues (`Fixes #N` or `Refs #N`), or null (#518).
export const awaitingApproval = async (github: Octokit, repo: string, issues: number[]): Promise<number | null> => {
  const found = await fixIssues(github, repo, issues);
  const closing: Candidate[] = closingNodes(found).map(node => ({ number: node.number, open: !node.closed, isDraft: node.isDraft, body: node.body }));
  const mentions: Candidate[] = found
    .flatMap(issue => issue?.timelineItems?.nodes ?? [])
    .map(({ source }) => ({ number: source?.number, open: source?.state === "OPEN", isDraft: source?.isDraft, body: source?.body }));
  return closing.concat(mentions).find(waitsOnKevin)?.number ?? null;
};
