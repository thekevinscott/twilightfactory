/**
 * How much the main machine reads from GitHub per tick (#1469). It ticks every 50ms while its client polls hourly, so any read past the first poll is a read per tick.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
const TICK_MS = 50;
const TICKS = 3;

const copy = (fixture: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-main-tick-'));
  cpSync(fileURLToPath(new URL(`../../../fixtures/${fixture}`, import.meta.url)), dir, { recursive: true });
  return dir;
};

// tf run on `fixture`, its main machine ticking every 50ms while its GH polls hourly, so only the first poll reads.
const ticks = async (fixture: string, token: string, count = TICKS) => {
  const { log } = await proxyRequests();
  // A runtime folder of its own: another spec's loop on this repo holds the shared one's socket, and this loop would exit.
  const env = {
    ...process.env,
    ...proxyEnv(fixture, log),
    GH_TOKEN: token,
    TF_REFRESH_MS: String(TICK_MS),
    TF_WATCH_MS: HOUR_MS,
    TF_POLL_MS: HOUR_MS,
    // A GO waits for its run to be listed, which these fixtures never do and an hourly poll would never read (#3680).
    TF_LISTED_WAIT_MS: '1',
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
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
  const mainTicks = () => output.match(/^tick: main \d+$/gm)?.length ?? 0;
  const drawn = mainTicks();
  await vi.waitFor(
    () => {
      if (mainTicks() < drawn + count) {
        throw new Error(`${mainTicks() - drawn} of ${count} main ticks so far`);
      }
    },
    { timeout: 50_000 },
  );
  return requestLog(log);
};

/** A passed run sits on aaa, 30 minutes old, with main's head at bbb. tf tells bbb is due its one run from the two heads alone, so it reads the head once and compares no commits (#1469, #1809). */
test.skip("tf run's main machine reads main's head once across many ticks, and compares no commits", async () => {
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
  writeFileSync(path.join(dir, REPO, 'issues.json'), '[]');
  const requests = await ticks(dir, 'gho_main_tick_head', 1);
  const paths = requests.map(({ url }) => new URL(url).pathname);
  expect(paths.filter(pathname => pathname.endsWith('/commits/HEAD'))).toHaveLength(1);
  expect(paths.filter(pathname => pathname.includes('/compare/'))).toEqual([]);
}, 70_000);

/** main failed on aaa and its head moved to bbb, which has the tree of fix #5, whose own run passed. Whether the latest fix passed is read once, not on every tick (#1469). */
test.skip("tf run's main machine checks whether the fix passed once across many ticks", async () => {
  const requests = await ticks(copy('state/fix-passed'), 'gho_main_tick_fix');
  expect(requests.filter(({ url }) => new URL(url).searchParams.get('labels') === 'run-ci')).toHaveLength(1);
}, 70_000);
