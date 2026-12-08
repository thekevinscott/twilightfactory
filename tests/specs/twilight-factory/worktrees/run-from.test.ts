import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';
import { loadConfig } from '../../../../packages/twilight-factory/src/config.ts';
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

test('With run_from = "green", tf moves the green branch on GitHub to main\'s last green commit', async ({ terminal }) => {
  const { repo, green } = behind('run_from = "green"\n');
  const { term, requests } = await startIn(terminal, repo, green);
  await waitForStatus(term, `tf: moved green to ${green.slice(0, 7)}`);
  const [write] = refWrites(requests());
  expect(write?.url).toMatch(/\/repos\/thekevinscott\/twilightfactory\/git\/refs\/heads\/green$/);
  expect(JSON.parse(write?.body ?? '{}')).toMatchObject({ sha: green, force: false });
});

test('With run_from = "green", tf checks out main\'s last green commit in .worktrees/green and builds it there', async ({ terminal }) => {
  const { repo, green } = behind('run_from = "green"\nafter_pull = "git rev-parse HEAD > built"\n');
  await startIn(terminal, repo, green);
  const built = path.join(repo, '.worktrees/green/built');
  await vi.waitFor(() => expect(existsSync(built)).toBe(true), { timeout: 15_000 });
  expect(readFileSync(built, 'utf8').trim()).toBe(green);
  expect(git(path.join(repo, '.worktrees/green'), 'rev-parse', 'HEAD')).toBe(green);
});

test('With run_from = "main", tf moves no green branch and makes no green worktree', async ({ terminal }) => {
  const { repo, green, head } = behind('run_from = "main"\n');
  const { term, requests } = await startIn(terminal, repo, green);
  await waitForStatus(term, `tf: pulled main to ${head.slice(0, 7)}`);
  expect(existsSync(path.join(repo, '.worktrees/green'))).toBe(false);
  expect(refWrites(requests())).toEqual([]);
});

test('A run_from other than green or main is a config error', async () => {
  const { repo } = behind('run_from = "tip"\n');
  await expect(loadConfig(repo)).rejects.toThrow('.twilightfactory.toml: run_from');
});
