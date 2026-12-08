import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const HOUR_MS = String(60 * 60 * 1000);
const REPO = 'api.github.com/repos/thekevinscott/twilightfactory';

const copy = (fixture: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-main-tick-'));
  cpSync(fileURLToPath(new URL(`../../../fixtures/${fixture}`, import.meta.url)), dir, { recursive: true });
  return dir;
};

// tf run on `fixture`, its main machine ticking every 200ms while its GH polls hourly, so only the first poll reads.
const ticks = async (fixture: string, token: string) => {
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: token, TF_REFRESH_MS: '200', TF_WATCH_MS: HOUR_MS, TF_POLL_MS: HOUR_MS };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  await vi.waitFor(
    () => {
      if (!/^main: /m.test(output)) {
        throw new Error('no main state yet');
      }
    },
    { timeout: 15_000 },
  );
  await sleep(3000);
  return requestLog(log);
};

// #1469: a passed run on aaa, 30 minutes old, with main's head at bbb one commit past it. Not due, so tf waits; the
// commits since the run are read once, not on every tick.
test("tf run's main machine compares the last run's head with main's once across many ticks", async () => {
  const dir = copy('run/go-plain');
  const createdAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const run = {
    id: 8,
    status: 'completed',
    conclusion: 'success',
    created_at: createdAt,
    run_started_at: createdAt,
    updated_at: createdAt,
    head_sha: 'aaa',
    display_title: 'Tests (plain)',
    html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/8',
  };
  writeFileSync(path.join(dir, REPO, 'actions/workflows/tests.yml/runs.json'), JSON.stringify({ total_count: 1, workflow_runs: [run] }));
  mkdirSync(path.join(dir, REPO, 'compare'));
  writeFileSync(path.join(dir, REPO, 'compare/aaa...bbb.json'), JSON.stringify({ ahead_by: 1, status: 'ahead' }));
  writeFileSync(path.join(dir, REPO, 'issues.json'), '[]');
  const requests = await ticks(dir, 'gho_main_tick_compare');
  expect(requests.filter(({ url }) => new URL(url).pathname.includes('/compare/'))).toHaveLength(1);
}, 30_000);

// #1469: main failed on aaa and its head moved to bbb, which has the tree of fix #5, whose own run passed. Whether the
// latest fix passed is read once, not on every tick.
test("tf run's main machine checks whether the fix passed once across many ticks", async () => {
  const requests = await ticks(copy('state/fix-passed'), 'gho_main_tick_fix');
  expect(requests.filter(({ url }) => new URL(url).searchParams.get('labels') === 'run-ci')).toHaveLength(1);
}, 30_000);

// #1469: main failed on aaa, still its head, and red issue #40 is open with #41 closing it. #41 is labeled run-ci once,
// not on every tick.
test("tf run's main machine labels a red issue's fix run-ci once across many ticks", async () => {
  const requests = await ticks('red-fixer/fix-pr', 'gho_main_tick_label');
  expect(requests.filter(({ method, url }) => method === 'POST' && url.includes('/issues/41/labels'))).toHaveLength(1);
}, 30_000);
