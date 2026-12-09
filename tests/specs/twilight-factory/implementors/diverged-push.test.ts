/**
 * A push rejected as non-fast-forward retried every minute for hours (#1038). tf now merges the remote branch in, then pushes.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

const commitFile = (dir: string, file: string, text: string, message: string) => {
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', message);
};

const diverged = () => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'main');
  git(dir, 'config', 'user.name', 'tf');
  git(dir, 'config', 'user.email', 'tf@example.com');
  commitFile(dir, 'tab.ts', 'keep the tab\n', 'Keep a tab picked while the issue loads');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');
  return { cwd, origin, dir };
};

/** An agent that amends a pushed commit diverges from its own remote branch. The merge must still land its new commit. */
test('DELIVER merges a diverged remote branch in and pushes, when the same change was rewritten locally', async () => {
  const { cwd, origin, dir } = diverged();
  git(dir, 'commit', '-q', '--amend', '-m', 'Keep a tab picked while the detail loads');
  commitFile(dir, 'fix.ts', 'the fix\n', 'Fix main');
  const target = pullRequestAgent({ github: fakeGitHub().github, repo, cwd, pr, launch: async () => undefined });
  await target.deliver(dir);
  expect(git(origin, 'rev-parse', 'issue-12')).toBe(git(dir, 'rev-parse', 'HEAD'));
  expect(git(origin, 'log', '--format=%s', 'issue-12')).toContain('Fix main');
});

/** Someone else's push to the branch must survive tf's delivery, not be overwritten by a force push. */
test('DELIVER merges in commits pushed by others and keeps them', async () => {
  const { cwd, origin, dir } = diverged();
  const other = path.join(cwd, 'other');
  git(cwd, 'clone', '-q', '-b', 'issue-12', origin, other);
  commitFile(other, 'other.ts', 'theirs\n', 'Their change');
  git(other, 'push', '-q', 'origin', 'issue-12');
  commitFile(dir, 'fix.ts', 'the fix\n', 'Fix main');
  const target = pullRequestAgent({ github: fakeGitHub().github, repo, cwd, pr, launch: async () => undefined });
  await target.deliver(dir);
  const subjects = git(origin, 'log', '--format=%s', 'issue-12');
  expect(subjects).toContain('Their change');
  expect(subjects).toContain('Fix main');
});
