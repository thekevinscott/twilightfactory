/**
 * A sweep notice marks git's output with a fixed `git failed: `, so a reader can tell it from tf's own reasons (#852).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { copiedRepos } from '../../../fixture-copy.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const repoWithMerged = (branch: string) => copiedRepos(`git-output.test:${branch}`, 'tf-worktrees-', () => buildRepoWithMerged(branch));

const buildRepoWithMerged = (branch: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-worktrees-template-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'worktree', 'add', '-q', `.worktrees/${branch}`, '-b', branch, 'main');
  git(path.join(repo, '.worktrees', branch), 'commit', '-q', '--allow-empty', '-m', branch);
  git(repo, 'update-ref', 'refs/remotes/origin/main', branch);
  git(repo, 'update-ref', `refs/remotes/origin/${branch}`, branch);
  return repo;
};

/** A locked worktree can't be removed. tf keeps it and shows git's own error after `git failed: `. */
test.skip("It marks git's error as git output when it cannot remove a merged worktree", async ({ terminal }) => {
  const repo = repoWithMerged('locked');
  git(repo, 'worktree', 'lock', '--reason', 'held', '.worktrees/locked');
  const { term } = await startTf(terminal, {
    fixture: 'worktrees/none',
    cwd: repo,
    cols: 200,
    env: { GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50', TF_HUNG_MS: '1' },
  });
  await waitForStatus(term, 'locked merged into main: kept .worktrees/locked: git failed: fatal: cannot remove a locked working tree');
  expect(existsSync(path.join(repo, '.worktrees/locked'))).toBe(true);
});
