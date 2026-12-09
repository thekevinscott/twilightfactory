import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const HOUR_MS = String(60 * 60 * 1000);

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

// #1575: a dispatch that never answered hung main's tick for hours, with no `main:` line, and every later tick folded into it.
test('A main tick whose dispatch never answers logs a main: error within the bound, and the next tick runs', async () => {
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv('run/dispatch-hangs', requests.log),
    GH_TOKEN: 'gho_main_tick_bound',
    TF_MAIN_TICK_MS: '2000',
    TF_GITHUB_STALL_MS: '1000',
    TF_REFRESH_MS: '200',
    TF_WATCH_MS: HOUR_MS,
    TF_POLL_MS: HOUR_MS,
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  let errors = '';
  child.stderr.on('data', (chunk: Buffer) => {
    errors += chunk.toString();
  });
  // A loaded runner can take over 10s to start tf; the bound is timed from the tick, not from the spawn.
  await expect
    .poll(
      () =>
        `${output}\nSTDERR:\n${errors}\nREQ:\n${requestLog(requests.log)
          .map(r => `${r.method} ${r.url}`)
          .join('\n')}`,
      { timeout: 15_000 },
    )
    .toMatch(/^main: error: .*did not finish.*$/m);
  await expect.poll(() => requestLog(requests.log).filter(isDispatch).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
}, 40_000);
