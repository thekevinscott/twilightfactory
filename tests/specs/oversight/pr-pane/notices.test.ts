/**
 * tf's notices, such as a merged pull request's worktree being removed, show on the issue's row and in its drilldown
 * rather than filling the chat (#366).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copiedRepos } from '../../../fixture-copy.ts';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// Pull request #85 closes issue #91 and merges after tf starts; its worktree's commit is already on origin/main, so tf removes it.
// TF_HUNG_MS is 1 ms, so the fresh worktree doesn't look like an agent is still working in it (#687).
const repoWithMergedWorktree = () =>
  path.join(
    copiedRepos('notices:merged-worktree', 'tf-notices-', () => {
      const root = mkdtempSync(path.join(tmpdir(), 'tf-notices-template-'));
      const repo = path.join(root, 'repo');
      const upstream = path.join(root, 'upstream.git');
      mkdirSync(repo);
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
      git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
      // tf reads origin to name the repo. git pull goes to a local remote, so it fails the same way every time without the network.
      git(root, 'init', '-q', '--bare', upstream);
      git(repo, 'remote', 'add', 'upstream', upstream);
      git(repo, 'config', 'branch.main.remote', 'upstream');
      git(repo, 'worktree', 'add', '-q', '.worktrees/branch-85', '-b', 'branch-85', 'HEAD');
      git(path.join(repo, '.worktrees/branch-85'), 'commit', '-q', '--allow-empty', '-m', 'branch-85');
      git(repo, 'update-ref', 'refs/remotes/origin/main', 'branch-85');
      return root;
    }),
    'repo',
  );

const NOTICE = '#85 merged: removed .worktrees/branch-85';

/** Pull request #85 closes #91, so its merge notice lands on #91's row and the chat stays clear. */
test.skip('A merge notice shows on the row of the issue its pull request closes, and not in the chat', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'notices/merged',
    cwd: repoWithMergedWorktree(),
    env: { GH_TOKEN: 'gho_notices', TF_POLL_MS: '50', TF_HUNG_MS: '1' },
    cols: 160,
  });
  await expectTerminal(term.getByText(NOTICE)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91\s+●\s+Open and in review/)).toBeVisible();
  expect(term.getByText(NOTICE).cells[0]?.row).toBe(term.getByText(/#91\s+●\s+Open and in review/).cells[0]?.row);
  await expectTerminal(term.getByText('tf: #85')).notToBeVisible();
});

/** A row has room for one notice. The drilldown keeps them all, each with the time it happened. */
test.skip("The issue's drilldown lists its notices with their times", async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'notices/merged',
    cwd: repoWithMergedWorktree(),
    env: { GH_TOKEN: 'gho_notices', TF_POLL_MS: '50', TF_HUNG_MS: '1' },
    cols: 160,
  });
  await expectTerminal(term.getByText(NOTICE)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  term.keyEnter();
  await expectTerminal(term.getByText('The pane shows tf notices.')).toBeVisible();
  await vi.waitFor(() => expect(term.getByText(/\d\d:\d\d:\d\d\s+#85 merged: removed \.worktrees\/branch-85/).cells.length).toBeGreaterThan(0));
});

/**
 * Startup removes .worktrees/old, which names no pull request; #85's merge then fails to pull main. Both notices stay in chat,
 * since neither has an issue row, and the second must not overwrite the first.
 */
test.skip('Notices that stay in chat do not replace each other', async ({ terminal }) => {
  const repo = repoWithMergedWorktree();
  git(repo, 'worktree', 'add', '-q', '.worktrees/old', '-b', 'old', 'main');
  git(repo, 'update-ref', 'refs/remotes/origin/old', 'old');
  const { term } = await startTf(terminal, {
    fixture: 'notices/merged',
    cwd: repo,
    env: { GH_TOKEN: 'gho_notices', TF_POLL_MS: '50', TF_HUNG_MS: '1' },
    cols: 160,
  });
  await expectTerminal(term.getByText('tf: did not pull main: There is no tracking information')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tf: old merged into main: removed .worktrees/old')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tf: did not pull main: There is no tracking information')).toBeVisible();
});
