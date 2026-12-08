import path from 'node:path';
import { expect, test } from 'vitest';
import { pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, commitChange, fakeGitHub, git, repo } from './fakes.ts';

// #1806: a push to a merged PR's branch leaves the PR merged at its old head, so nobody would read those commits.

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

test("The PR's DELIVER keeps commits made after the PR merged under refs/tf/undelivered instead of pushing them", async () => {
  const { cwd, origin } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:issue-12');
  const mergedHead = git(origin, 'rev-parse', 'issue-12');
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'fetch', '-q', 'origin', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'origin/issue-12');
  commitChange(dir, '-m', 'Act on a comment after the merge');
  const github = fakeGitHub(({ url }) => {
    if (new URL(url).pathname.endsWith('/pulls/40')) {
      return { number: 40, state: 'closed', merged: true, merged_at: '2026-12-08T00:00:00Z', head: { ref: 'issue-12', sha: mergedHead } };
    }
    return {};
  });
  const target = pullRequestAgent({ github: github.github, repo, cwd, pr, launch: async () => undefined });

  await target.deliver(dir);

  expect(git(origin, 'rev-parse', 'issue-12')).toBe(mergedHead);
  expect(git(dir, 'rev-parse', 'refs/tf/undelivered/issue-12')).toBe(git(dir, 'rev-parse', 'HEAD'));
  expect(github.requests.filter(({ method }) => method !== 'GET')).toEqual([]);
});
