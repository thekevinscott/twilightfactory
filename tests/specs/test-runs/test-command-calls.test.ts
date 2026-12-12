/**
 * What a waiting `tf test` costs on the GitHub token that tf and every agent share. One night eighteen of them waited at
 * once and the token ran out, and the agents lost track of their runs (#2932).
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const write = (file: string, body: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(body));
};

const WAITERS = 3;
const WATCH_MS = 200;
// The loop's watch polls the open pull request list every WATCH_MS, so its reads count its ticks.
const WAITED_TICKS = 15;

// Every read of a runs list, the repository's or pr-tests.yml's, as opposed to one run's jobs or logs.
const runsList = /\/actions\/(?:workflows\/pr-tests\.yml\/)?runs(?:\?|$)/;

/**
 * Several `tf test`s wait on runs still going while the loop watches GitHub often. The runs list they wait on is the one
 * tf already reads on its slow poll, so waiting adds no reads of its own, however many wait and however often the
 * loop's watch ticks (#2932).
 */
test('waiting tf tests read no runs list beyond the loop’s own poll', async () => {
  const cwd = gitRepo();
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['config', 'remote.origin.pushurl', bare], { cwd });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();

  const fixture = mkdtempSync(path.join(tmpdir(), 'tf-test-calls-'));
  const repo = path.join(fixture, 'api.github.com', 'repos', 'thekevinscott', 'twilightfactory');
  const now = new Date().toISOString();
  const runs = {
    total_count: 1,
    workflow_runs: [
      {
        id: 4343,
        status: 'in_progress',
        conclusion: null,
        head_branch: 'tf-test/anything',
        head_sha: sha,
        path: '.github/workflows/pr-tests.yml',
        created_at: now,
        updated_at: now,
        run_started_at: now,
        display_title: 'PR tests (tf-test/anything)',
        html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/4343',
      },
    ],
  };
  write(path.join(repo, 'actions', 'workflows', 'pr-tests.yml', 'dispatches.json'), { workflow_run_id: 4343 });
  write(path.join(repo, 'actions', 'workflows', 'pr-tests.yml', 'runs.json'), runs);
  write(path.join(repo, 'actions', 'runs.json'), runs);

  const { log: commands } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture, commands), GH_TOKEN: 'gho_tf_test' }, { watch: String(WATCH_MS) });
  const requests = () => requestLog(loopLog(commands));
  for (let waiter = 0; waiter < WAITERS; waiter += 1) {
    const child = spawn(cli[0], [...cli.slice(1), 'test', `tests/specs/waiter-${waiter}.test.ts`], { cwd, env, stdio: 'ignore' });
    onTestFinished(() => {
      child.kill('SIGKILL');
    });
  }
  const dispatched = () => requests().filter(({ method, url }) => method === 'POST' && url.endsWith('/actions/workflows/pr-tests.yml/dispatches')).length;
  await expect.poll(dispatched, { timeout: 30_000, interval: 100 }).toBeGreaterThanOrEqual(WAITERS);
  const listReads = () => requests().filter(({ method, url }) => method === 'GET' && runsList.test(url)).length;
  const ticks = () => requests().filter(({ method, url }) => method === 'GET' && new URL(url).pathname === '/repos/thekevinscott/twilightfactory/pulls').length;
  const moreTicks = (count: number) => {
    const at = ticks();
    return expect.poll(ticks, { timeout: 30_000, interval: 50 }).toBeGreaterThanOrEqual(at + count);
  };
  // The first listener's read, at once, is the one every waiter shares.
  await expect.poll(listReads, { timeout: 30_000, interval: 50 }).toBeGreaterThan(0);
  await moreTicks(2);
  const before = listReads();

  await moreTicks(WAITED_TICKS);

  expect(listReads() - before).toBe(0);
}, 60_000);
