/**
 * With merge = "train", a train lands the issue's PR, not GitHub's per-PR auto-merge (#1802).
 */
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueAgent } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { checkout, commitChange, fakeGitHub, git, repo } from './fakes.ts';

const delivering = () =>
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
      return [];
    }
    if (url.endsWith('/pulls/40')) {
      return { node_id: 'PR_40', draft: false };
    }
    return {};
  });

const graphql = (requests: { url: string; body: Record<string, unknown> | undefined }[]) =>
  requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query).match(/(?:query|mutation) (?<name>\w+)/)?.groups?.name);

/** Auto-merge on a feeder would let it land alone and skip the batch's tests. The PR still opens ready and still says `Fixes #N`. */
test("The issue's DELIVER opens a ready PR that fixes the issue without auto-merge under merge = train", async () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing');
  const github = delivering();
  const target = issueAgent({
    github: github.github,
    repo,
    cwd,
    issue: { number: 12, title: 'The thing is broken', labels: ['claim'] },
    launch: async () => undefined,
    merge: 'train',
  });
  await target.deliver(dir);
  expect(graphql(github.requests)).toEqual(['RepositoryId', 'PullRequestCreate']);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  const { input } = (created?.body?.variables ?? {}) as { input: { body: string; draft: boolean } };
  expect(input.draft).toBe(false);
  expect(input.body).toContain('Fixes #12');
});
