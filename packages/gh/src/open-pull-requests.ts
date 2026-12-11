import type { Octokit } from '@octokit/rest';
import { LRUCache } from 'lru-cache';
import type { IssuePullRequest } from './fix-pull-requests.js';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// Every pull request on the branch, open or closed, newest first. A REST read, so an unchanged answer is a free 304
// (#1377).
export const branchPullRequests = async (github: Octokit, repo: string, branch: string): Promise<IssuePullRequest[]> => {
  const { owner } = split(repo);
  const { data } = await github.rest.pulls.list({ ...split(repo), head: `${owner}:${branch}`, state: 'all', per_page: 100 });
  return data
    .map(pr => ({
      number: pr.number,
      branch: pr.head.ref,
      headSha: pr.head.sha,
      merged: pr.merged_at !== null,
      draft: pr.draft ?? false,
      url: pr.html_url,
      closed: pr.state === 'closed',
    }))
    .toSorted((a, b) => b.number - a.number);
};

// The open pull requests on the branch, from the open list: its URL is the hub's, so they share one ETag and a check
// per issue costs nothing while the list stands still (#2956).
export const openBranchPullRequests = async (github: Octokit, repo: string, branch: string): Promise<number[]> => {
  const { owner } = split(repo);
  const { data } = await github.rest.pulls.list({ ...split(repo), state: 'open', per_page: 100 });
  // A fork's branch of the same name is not this one; its label names the fork's owner.
  const label = (pr: (typeof data)[number]) => (pr.head as { label?: string }).label ?? `${owner}:${pr.head.ref}`;
  return data.filter(pr => pr.head.ref === branch && label(pr) === `${owner}:${branch}`).map(pr => pr.number);
};

export interface OpenPullRequest {
  number: number;
  draft: boolean;
  labels: string[];
  // The issues it closes when it merges.
  closes: number[];
}

const openClosesQuery = `query OpenPullRequestCloses($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: 100) { nodes { number closingIssuesReferences(first: 50) { nodes { number } } } }
  }
}`;

// GraphQL has no 304, so the closing references are asked again only when the open list changes. Editing a pull
// request bumps its updated_at, which changes the list.
const closesOf = new LRUCache<string, { list: string; closes: Map<number, number[]> }>({ max: 20 });

// The open pull requests, newest first, with the issues each closes: one REST read and, when it changed, one query.
export const openPullRequests = async (github: Octokit, repo: string): Promise<OpenPullRequest[]> => {
  const { data } = await github.rest.pulls.list({ ...split(repo), state: 'open', per_page: 100 });
  const list = data.map(pr => `${pr.number}@${pr.updated_at}`).join(',');
  let known = closesOf.get(repo);
  if (known?.list !== list) {
    const closes = new Map<number, number[]>();
    if (data.length > 0) {
      const result = await github.graphql<{
        repository: { pullRequests: { nodes: { number: number; closingIssuesReferences: { nodes: { number: number }[] } }[] } };
      }>(openClosesQuery, split(repo));
      for (const node of result.repository.pullRequests.nodes) {
        closes.set(
          node.number,
          node.closingIssuesReferences.nodes.map(issue => issue.number),
        );
      }
    }
    known = { list, closes };
    closesOf.set(repo, known);
  }
  const { closes } = known;
  return data.map(pr => ({
    number: pr.number,
    draft: pr.draft ?? false,
    labels: (pr.labels ?? []).map(label => label.name),
    closes: closes.get(pr.number) ?? [],
  }));
};
