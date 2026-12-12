/**
 * The review site's system and trains views read pull requests and issues from tf's local store, never from GitHub:
 * the open pull requests and the issues tf's agents work on come from the copies under `.twilightfactory/` (#3390, #3273).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const REPO = 'https://github.com/thekevinscott/twilightfactory';

const serve = (cwd: string, env: NodeJS.ProcessEnv) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

const store = (cwd: string, kind: 'pull-requests' | 'issues', number: number, record: object) => {
  const dir = path.join(cwd, '.twilightfactory', kind);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${number}.json`), `${JSON.stringify({ number, ...record }, null, 2)}\n`);
};

const pullRequest = (number: number, title: string, state: string) => ({
  title,
  body: '',
  url: `${REPO}/pull/${number}`,
  author: 'thekevinbot',
  head: `issue-${number}`,
  base: 'main',
  headSha: `${number}`.padStart(40, '0'),
  state,
  draft: false,
  mergeable: 'mergeable',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  mergedAt: null,
  mergeCommit: null,
  fixes: [],
  comments: [],
});

/**
 * GitHub knows no pull requests or issues here; only the store does. The view still lists the open pull request with
 * its stored title, leaves out the merged one, and shows the issue an agent works on.
 */
test.skip('The system view lists pull requests and issues from the store, while GitHub knows none of them', async () => {
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', path.join(cwd, '.worktrees', 'issue-30'), '-b', 'issue-30'], { cwd });
  store(cwd, 'pull-requests', 11, pullRequest(11, 'Wait in the queue', 'open'));
  store(cwd, 'pull-requests', 12, pullRequest(12, 'Already merged', 'merged'));
  store(cwd, 'issues', 30, {
    title: 'Work with no pull request yet',
    body: '',
    state: 'open',
    labels: [],
    author: 'thekevinscott',
    url: `${REPO}/issues/30`,
    comments: [],
  });
  const { log } = await proxyRequests();
  const empty = mkdtempSync(path.join(tmpdir(), 'tf-system-store-'));
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(empty, log), GH_TOKEN: 'gho_system_store' });
  const url = await serve(cwd, env);

  const answer = await fetch(`${url}api/system`);
  expect(answer.status).toBe(200);
  const system = (await answer.json()) as { apart: { number: number }[]; working: { number: number }[] };
  expect(system.apart).toEqual([expect.objectContaining({ number: 11, title: 'Wait in the queue', url: `${REPO}/pull/11` })]);
  expect(system.working).toEqual([{ number: 30, title: 'Work with no pull request yet', url: `${REPO}/issues/30` }]);
}, 60_000);
