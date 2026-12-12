/**
 * A branch someone else pushed to while its agent has not committed yet (#2010). The local branch still points at main,
 * but origin's holds work main lacks, so tf must not call it merged or remove its worktree. The spec runs tf on a repo
 * whose origin refs are set by hand, as after a fetch (#2370).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { copiedRepos } from '../../../fixture-copy.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// `old` is pushed and in main, so the sweep's line for it shows the sweep has run. issue-18 is fresh, at main, and
// origin's issue-18 holds a commit main lacks.
const repoWith = () => copiedRepos('pushed-by-someone-else.test:issue-18', 'tf-pushed-', buildRepoWith);

const buildRepoWith = () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-pushed-template-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(repo, 'worktree', 'add', '-q', '.worktrees/issue-18', '-b', 'issue-18', 'origin/main');
  const theirs = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'pushed by someone else');
  git(repo, 'update-ref', 'refs/remotes/origin/issue-18', theirs);
  git(repo, 'worktree', 'add', '-q', '.worktrees/old', '-b', 'old', 'origin/main');
  git(path.join(repo, '.worktrees/old'), 'commit', '-q', '--allow-empty', '-m', 'old');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'old');
  git(repo, 'update-ref', 'refs/remotes/origin/old', 'old');
  return repo;
};

/** Between agent runs nothing else keeps the worktree, so a wrong "merged" would remove it and log a merge that never happened. */
test.skip('The sweep keeps a fresh worktree whose branch on origin holds a commit main lacks, and says nothing merged', async ({ terminal }) => {
  const repo = repoWith();
  // No agent counts as at work in a worktree, as between agent runs.
  const { term } = await startTf(terminal, {
    fixture: 'worktrees/none',
    cwd: repo,
    cols: 160,
    env: { GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50', TF_HUNG_MS: '1' },
  });
  await waitForStatus(term, 'old merged into main: removed .worktrees/old and branch old');
  await expectTerminal(term.getByText('issue-18 merged')).notToBeVisible();
  expect(existsSync(path.join(repo, '.worktrees', 'issue-18'))).toBe(true);
  expect(git(repo, 'branch', '--list', 'issue-18')).not.toBe('');
});
