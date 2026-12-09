/**
 * A branch someone else pushed to while its agent has not committed yet (#2010). The local branch still points at main, but origin's holds work main lacks, so tf must not call it merged or remove its worktree.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { sweepWorktrees } from '../../../../packages/twilight-factory/src/worktrees.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// No agent counts as at work in the worktree, as between agent runs.
beforeEach(() => {
  process.env.TF_HUNG_MS = '1';
});

/** Between agent runs nothing else keeps the worktree, so a wrong "merged" would remove it and log a merge that never happened. */
test('The sweep keeps a fresh worktree whose branch on origin holds a commit main lacks, and says nothing merged', async () => {
  const origin = mkdtempSync(path.join(tmpdir(), 'tf-pushed-origin-'));
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'tf-pushed-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '.worktrees/issue-18', '-b', 'issue-18', 'origin/main');
  const scratch = mkdtempSync(path.join(tmpdir(), 'tf-pushed-scratch-'));
  git(scratch, 'clone', '-q', origin, '.');
  git(scratch, 'commit', '-q', '--allow-empty', '-m', 'pushed by someone else');
  git(scratch, 'push', '-q', 'origin', 'HEAD:issue-18');

  const lines = await sweepWorktrees(repo, new Map());

  expect(lines).toEqual([]);
  expect(existsSync(path.join(repo, '.worktrees', 'issue-18'))).toBe(true);
  expect(git(repo, 'branch', '--list', 'issue-18')).not.toBe('');
});
