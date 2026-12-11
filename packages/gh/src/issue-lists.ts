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

export const issueList = async (github: Octokit, repo: string, state: 'open' | 'closed' | 'all'): Promise<ListedIssue[]> =>
  (await github.rest.issues.listForRepo({ ...split(repo), state, per_page: 100 })).data;

// Issues created at or after `since`, newest first, read a page at a time until one reaches past it. Pull requests are left out.
export const issuesFiledSince = async (github: Octokit, repo: string, since: string, pages = 10): Promise<ListedIssue[]> => {
  const filed: ListedIssue[] = [];
  for (let page = 1; page <= pages; page += 1) {
    const { data } = await github.rest.issues.listForRepo({ ...split(repo), state: 'all', sort: 'created', direction: 'desc', per_page: 100, page });
    filed.push(...data.filter(issue => issue.created_at >= since));
    if (data.length < 100 || data.some(issue => issue.created_at < since)) {
      break;
    }
  }
  return filed.filter(issue => !issue.pull_request);
};
