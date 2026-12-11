// The open pull request that closes an issue, or failing that one on its branch, as the issue view's PR and Diff tabs draw it
// (#939). The closing reference is what the issue's row shows, so the view matches it whatever the branch (#1327).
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
  // Each file's header and patch, as `git diff` prints them; GitHub leaves out a binary or very large file's patch.
  diff: string[];
  additions: number;
  deletions: number;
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
  const [{ data: comments }, { data: files }] = await Promise.all([
    github.rest.issues.listComments({ ...split(repo), issue_number: pr.number, per_page: 100 }),
    github.rest.pulls.listFiles({ ...split(repo), pull_number: pr.number, per_page: 100 }),
  ]);
  return {
    number: pr.number,
    title: pr.title,
    url: pr.html_url,
    body: pr.body ?? '',
    comments: comments.map(comment => ({ author: comment.user?.login ?? '', createdAt: comment.created_at, body: comment.body ?? '' })),
    diff: files.flatMap(({ filename, patch }) => [`diff --git a/${filename} b/${filename}`].concat((patch ?? 'Binary or too large to show').split('\n'))),
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
};
