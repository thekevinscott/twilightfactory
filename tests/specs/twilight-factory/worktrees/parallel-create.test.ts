/** Creating several worktrees at once (#1748). */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { ensureWorktree, issueBranch } from '../../../../packages/twilight-factory/src/agent-worktree.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const upstream = (repo: string, branch: string) => {
  try {
    return git(repo, 'config', `branch.${branch}.merge`);
  } catch {
    return 'none';
  }
};

const repoWithOrigin = () => {
  const origin = mkdtempSync(path.join(tmpdir(), 'tf-parallel-origin-'));
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'init');
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-parallel-'));
  git(repo, 'clone', '-q', origin, '.');
  // Offline: each fetch fails at once, so the three adds start together, as when GitHub answers in step.
  git(repo, 'remote', 'set-url', 'origin', path.join(origin, 'gone'));
  return repo;
};

/** Worktrees made at once raced on `.git/config`'s lock, and a branch was left with no upstream (#1748). The race depends on timing, so the test runs 50 rounds of three. */
test('tf starting agents on three new issues at once creates all three worktrees, each branch tracking its upstream', async () => {
  // The race depends on timing, so many rounds of three make it show up on a run without the fix.
  for (let round = 0; round < 50; round += 1) {
    const repo = repoWithOrigin();
    const branches = [1741, 1742, 1743].map(issueBranch);
    const results = await Promise.allSettled(branches.map(branch => ensureWorktree(repo, path.join(repo, '.worktrees', branch), branch)));
    expect(results.filter(({ status }) => status === 'rejected')).toEqual([]);
    for (const branch of branches) {
      expect(upstream(repo, branch), branch).toBe('refs/heads/main');
    }
  }
});
