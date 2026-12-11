/** The retired `run_from = "green"` setting moves no green branch and makes no green worktree (#1698). Both specs run tf itself (#2370). */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { greenFixture } from '../../../green-run.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// Main's upstream is a local bare repo two commits past it, so a fetch works without a network. The first of them is
// green, the second untested.
const behind = (config: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-green-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, '.twilightfactory.toml'), config);
  git(repo, 'add', '.twilightfactory.toml');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-upstream-'));
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'push', '-q', bare, 'main');
  const clone = mkdtempSync(path.join(tmpdir(), 'tf-clone-'));
  git(clone, 'clone', '-q', bare, '.');
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'passed its tests');
  const green = git(clone, 'rev-parse', 'HEAD');
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'not tested yet');
  const head = git(clone, 'rev-parse', 'HEAD');
  git(clone, 'push', '-q', 'origin', 'main');
  git(repo, 'remote', 'add', 'upstream', bare);
  git(repo, 'config', 'branch.main.remote', 'upstream');
  git(repo, 'config', 'branch.main.merge', 'refs/heads/main');
  return { repo, green, head };
};

const startIn = async (terminal: Parameters<typeof startTf>[0], repo: string, green: string) => {
  const requests = await proxyRequests();
  const fixture = greenFixture('worktrees/none', green);
  const { term } = await startTf(terminal, { fixture, log: requests.log, cwd: repo, cols: 160, env: { GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50' } });
  return { term, requests: () => requestLog(requests.log) };
};

const refWrites = (requests: { method: string; url: string }[]) => requests.filter(({ method, url }) => method !== 'GET' && url.includes('/git/refs'));

/** tf runs from main now that main only moves on a passing train (#1810). An old config must not bring back the green worktree or its ref writes on GitHub. */
test('With run_from = "green" left in the config, tf moves no green branch and makes no green worktree', async ({ terminal }) => {
  const { repo, green, head } = behind('run_from = "green"\n');
  const { term, requests } = await startIn(terminal, repo, green);
  await waitForStatus(term, `tf: pulled main to ${head.slice(0, 7)}`);
  expect(existsSync(path.join(repo, '.worktrees/green'))).toBe(false);
  expect(refWrites(requests())).toEqual([]);
});

/** Loading the config warns about `run_from`, so a repository with the old key learns it does nothing. */
test('run_from is an unknown key in the config', async ({ terminal }) => {
  const { repo, green } = behind('run_from = "green"\n');
  const { term } = await startIn(terminal, repo, green);
  await waitForStatus(term, /⚠ \.twilightfactory\.toml: unknown key run_from/);
});
