import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { ensureWorktree, issueBranch } from '../../../../packages/twilight-factory/src/agent-worktree.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const repoWithOrigin = () => {
  const origin = mkdtempSync(path.join(tmpdir(), 'tf-config-locked-origin-'));
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'init');
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-config-locked-'));
  git(repo, 'clone', '-q', origin, '.');
  git(repo, 'remote', 'set-url', 'origin', path.join(origin, 'gone'));
  return repo;
};

// #1815: another git process writing .git/config at the same moment made tf's worktree adds fail on its lock.
test('tf starting several issues in one tick creates every worktree with no git error while another process holds .git/config', async () => {
  const repo = repoWithOrigin();
  const lock = path.join(repo, '.git', 'config.lock');
  writeFileSync(lock, '');
  const released = new Promise<void>(resolve => {
    setTimeout(() => {
      rmSync(lock);
      resolve();
    }, 500);
  });
  const branches = [1799, 1800, 1801].map(issueBranch);
  const results = await Promise.allSettled(branches.map(branch => ensureWorktree(repo, path.join(repo, '.worktrees', branch), branch)));
  await released;
  expect(results.filter(({ status }) => status === 'rejected')).toEqual([]);
  for (const branch of branches) {
    expect(git(repo, 'config', `branch.${branch}.merge`), branch).toBe('refs/heads/main');
  }
});
