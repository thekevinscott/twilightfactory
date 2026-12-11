import type { Octokit } from '@octokit/rest';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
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

type FixIssue = {
  labels?: { nodes: { name: string }[] };
  closedByPullRequestsReferences: { nodes: FixNode[] };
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
    if ((node.closed && !node.merged) || (found && found.number > node.number)) {
      continue;
    }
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

export const ICEBOX_LABEL = 'icebox';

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
    .map(node => ({
      number: node.number,
      branch: node.headRefName,
      headSha: node.headRefOid,
      merged: node.merged,
      draft: node.isDraft,
      url: node.url,
      closed: node.closed,
    }))
    .toSorted((a, b) => b.number - a.number);
};

// Comments first, so the pull request says why it closed.
export const closePullRequest = async (github: Octokit, repo: string, number: number, body?: string): Promise<void> => {
  if (body !== undefined) {
    await github.rest.issues.createComment({ ...split(repo), issue_number: number, body });
  }
  await github.rest.pulls.update({ ...split(repo), pull_number: number, state: 'closed' });
};
