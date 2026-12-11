/**
 * tf pulls main when a fetch marks several heads for merge (#732). Overlapping fetches leave that in FETCH_HEAD, and `git pull --ff-only` then fails each time.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A fetch that marks several heads for merge is what overlapping fetches leave in FETCH_HEAD (#732).
// A second merge entry on main makes every fetch do that, so `git pull --ff-only` fails each time.
const behindWithSeveralHeads = () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-pull-heads-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-upstream-'));
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'push', '-q', bare, 'main', 'main:other');
  const clone = mkdtempSync(path.join(tmpdir(), 'tf-clone-'));
  git(clone, 'clone', '-q', bare, '.');
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'merged in a burst');
  git(clone, 'push', '-q', 'origin', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'remote', 'add', 'upstream', bare);
  git(repo, 'config', 'branch.main.remote', 'upstream');
  git(repo, 'config', 'branch.main.merge', 'refs/heads/main');
  git(repo, 'config', '--add', 'branch.main.merge', 'refs/heads/other');
  return { repo, sha: git(clone, 'rev-parse', '--short', 'HEAD') };
};

/** A second merge entry on main makes every fetch mark two heads. tf must still fast-forward main to its upstream. */
test('It fast-forwards main when a fetch marks several heads for merge', async ({ terminal }) => {
  const { repo, sha } = behindWithSeveralHeads();
  const { term } = await startTf(terminal, { fixture: 'worktrees/none', cwd: repo, cols: 160, env: { GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50' } });
  await waitForStatus(term, `tf: pulled main to ${sha}`);
  expect(git(repo, 'rev-parse', '--short', 'main')).toBe(sha);
});
