import path from 'node:path';
import { issueImplementor } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { commitChange, checkout, fakeGitHub, git, repo } from './fakes.ts';

export const setup = () => {
  const { cwd, origin } = checkout();
  const github = fakeGitHub();
  let entered = 0;
  let stops = 0;
  const actions = issueImplementor({
    github: github.github,
    repo,
    cwd,
    issue: 12,
    agent: async () => {
      entered += 1;
    },
    stopAgent: () => {
      stops += 1;
    },
  });
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  return { cwd, origin, dir, github, actions, entered: () => entered, stops: () => stops };
};

export const commitIn = (cwd: string, dir: string) => {
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing');
};

// #1377: the branch's pull requests come from a REST read, which a 304 makes free.
const restPulls = (pulls: unknown[]) =>
  (pulls as { number: number; headRefName: string; headRefOid: string; merged: boolean; closed: boolean; isDraft: boolean }[]).map(pr => ({
    number: pr.number,
    head: { ref: pr.headRefName, sha: pr.headRefOid },
    merged_at: pr.merged ? 'then' : null,
    state: pr.closed ? 'closed' : 'open',
    draft: pr.isDraft,
    html_url: '',
  }));

export const delivering = (pulls: unknown[]) =>
  fakeGitHub(({ url, body }) => {
    if (url.endsWith('/graphql')) {
      const query = String(body?.query);
      if (query.includes('RepositoryId')) {
        return { data: { repository: { id: 'R_1' } } };
      }
      if (query.includes('PullRequestCreate')) {
        return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
      }
      return { data: {} };
    }
    if (new URL(url).pathname.endsWith('/pulls')) {
      return restPulls(pulls);
    }
    if (url.endsWith('/pulls/40')) {
      return { node_id: 'PR_40', draft: false };
    }
    return {};
  });

export const graphql = (requests: { url: string; body: Record<string, unknown> | undefined }[]) =>
  requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query).match(/(?:query|mutation) (?<name>\w+)/)?.groups?.name);
