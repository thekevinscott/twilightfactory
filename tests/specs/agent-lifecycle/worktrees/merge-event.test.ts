/** tf cleans up a worktree as soon as its pull request merges (#670). */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { copiedRepos } from '../../../fixture-copy.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A worktree on branch `merged`, not yet pushed, so tf keeps it until a pull request on it closes.
const repoWithWorktree = () => copiedRepos('merge-event.test:merged', 'tf-merge-event-', buildRepoWithWorktree);

const buildRepoWithWorktree = () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-merge-event-template-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(repo, 'worktree', 'add', '-q', '.worktrees/merged', '-b', 'merged', 'origin/main');
  return repo;
};

/** The poll is set far past the test's end, so only the change in the pull request list can start the sweep (#670). TF_HUNG_MS is 1ms, so the fresh worktree doesn't look like an agent is still working in it (#687). */
test.skip('It removes the worktree of a pull request that merges while tf runs, without waiting for a poll', async ({ terminal }) => {
  const repo = repoWithWorktree();
  const { term, log } = await startTf(terminal, {
    fixture: 'worktrees/none',
    cwd: repo,
    cols: 160,
    env: { GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '600000', TF_WATCH_MS: '50', TF_HUNG_MS: '1' },
  });
  expect(existsSync(path.join(repo, '.worktrees/merged'))).toBe(true);
  proxyEnv('worktrees/closed', log);
  await waitForStatus(term, '#44 merged: removed .worktrees/merged and branch merged');
  expect(existsSync(path.join(repo, '.worktrees/merged'))).toBe(false);
}, 30_000);
