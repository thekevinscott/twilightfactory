// The open pull request that closes an issue, or failing that one on its branch, as the issue view's PR tab draws it
// (#939). Its diff comes from tf's local copy of the pull requests, not from here (#3402). The closing reference is what the issue's row shows, so the view matches it whatever the branch (#1327).
import type { Octokit } from '@octokit/rest';
import { issuePullRequests } from './fix-pull-requests.js';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

export interface BranchPullRequest {
  number: number;
  title: string;
  url: string;
  body: string;
  comments: { author: string; createdAt: string; body: string }[];
}

export const issuePullRequest = async (github: Octokit, repo: string, issue: number): Promise<BranchPullRequest | undefined> => {
  const [{ data }, closing] = await Promise.all([
    github.rest.pulls.list({ ...split(repo), state: 'open', per_page: 100 }),
    issuePullRequests(github, repo, issue).catch(() => []),
  ]);
  const closer = closing.find(({ merged }) => !merged);
  const pr = data.find(({ number }) => number === closer?.number) ?? data.find(({ head }) => head.ref === `issue-${issue}`);
  if (!pr) {
    return undefined;
  }
  const { data: comments } = await github.rest.issues.listComments({ ...split(repo), issue_number: pr.number, per_page: 100 });
  return {
    number: pr.number,
    title: pr.title,
    url: pr.html_url,
    body: pr.body ?? '',
    comments: comments.map(comment => ({ author: comment.user?.login ?? '', createdAt: comment.created_at, body: comment.body ?? '' })),
  };
};
