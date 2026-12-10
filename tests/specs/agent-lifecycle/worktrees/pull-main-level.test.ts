/**
 * tf pulls main at startup, not only after a merge it saw (#436). main's upstream is a local bare repo one commit ahead, so `git pull` works without a network.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// Main's upstream is a local bare repo one commit ahead, so `git pull` works without a network.
const behindUpstream = () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-pull-main-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-upstream-'));
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'push', '-q', bare, 'main');
  const clone = mkdtempSync(path.join(tmpdir(), 'tf-clone-'));
  git(clone, 'clone', '-q', bare, '.');
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'merged while tf was down');
  git(clone, 'push', '-q', 'origin', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'remote', 'add', 'upstream', bare);
  git(repo, 'config', 'branch.main.remote', 'upstream');
  git(repo, 'config', 'branch.main.merge', 'refs/heads/main');
  return { repo, sha: git(clone, 'rev-parse', '--short', 'HEAD') };
};

/** A commit merged while tf was down still lands in the checkout, so the loop doesn't run old code until the next merge. */
test('It fast-forwards a main that fell behind while tf was not running, with no merge since it started', async ({ terminal }) => {
  const { repo, sha } = behindUpstream();
  const { term } = await startTf(terminal, { fixture: 'worktrees/none', cwd: repo, cols: 160, env: { GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50' } });
  await waitForStatus(term, `tf: pulled main to ${sha}`);
  expect(git(repo, 'rev-parse', '--short', 'main')).toBe(sha);
});
