/**
 * A push to a merged PR's branch leaves the PR merged at its old head, so nobody would read those commits (#1806). They go to a new PR off main instead of sitting under refs/tf/undelivered (#1883).
 */
import path from 'node:path';
import { expect, test } from 'vitest';
import { pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, commitChange, fakeGitHub, git, repo } from './fakes.ts';

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

/** An agent can still be acting on a comment when its PR merges. Its late commits get their own PR into main, and the merged branch keeps the head that merged. */
test("The PR's DELIVER opens a new PR into main with commits made after the PR merged, and leaves the merged branch alone", async () => {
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
  const opened = github.requests.filter(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls'));
  expect(opened).toHaveLength(1);
  const { head, base } = (opened[0]?.body ?? {}) as { head?: string; base?: string };
  expect(base).toBe('main');
  expect(head).not.toBe('issue-12');
  expect(git(origin, 'rev-parse', String(head))).toBe(git(dir, 'rev-parse', 'HEAD'));
});
