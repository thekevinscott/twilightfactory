import type { Octokit } from '@octokit/rest';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

export type ListedIssue = Awaited<ReturnType<Octokit['rest']['issues']['listForRepo']>>['data'][number];
export type SubIssue = Awaited<ReturnType<Octokit['rest']['issues']['listSubIssues']>>['data'][number];
export type RepoComment = Awaited<ReturnType<Octokit['rest']['issues']['listCommentsForRepo']>>['data'][number];

// The issues endpoint returns pull requests too.
export const openIssueList = async (github: Octokit, repo: string): Promise<ListedIssue[]> =>
  (await github.rest.issues.listForRepo({ ...split(repo), state: 'open', per_page: 100 })).data;

// GitHub can't sort by close time, so this is the most recently updated.
export const closedIssueList = async (github: Octokit, repo: string, count: number): Promise<ListedIssue[]> =>
  (await github.rest.issues.listForRepo({ ...split(repo), state: 'closed', sort: 'updated', direction: 'desc', per_page: count })).data;

export const subIssueList = async (github: Octokit, repo: string, number: number): Promise<SubIssue[]> =>
  (await github.rest.issues.listSubIssues({ ...split(repo), issue_number: number, per_page: 100 })).data;

// The repository's newest 100 comments, across every issue and pull request.
export const recentRepoComments = async (github: Octokit, repo: string): Promise<RepoComment[]> =>
  (await github.rest.issues.listCommentsForRepo({ ...split(repo), sort: 'created', direction: 'desc', per_page: 100 })).data;

// The issues that block one, open and closed.
export const blockerList = async (github: Octokit, repo: string, number: number): Promise<{ number: number; state: string }[]> =>
  (await github.request('GET /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by', { ...split(repo), issue_number: number, per_page: 100 }))
    .data as { number: number; state: string }[];
