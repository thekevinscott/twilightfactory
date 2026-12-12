/** Each tick of the main machine has a time bound (#1575). */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const HOUR_MS = String(60 * 60 * 1000);

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

/** A dispatch that never answered hung main's tick for hours, with no `main:` line, and every later tick folded into it (#1575). Now the tick logs an error at the bound and the next tick dispatches again. */
test.skip('A main tick whose dispatch never answers logs a main: error within the bound, and the next tick runs', async () => {
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv('run/dispatch-hangs', requests.log),
    GH_TOKEN: 'gho_main_tick_bound',
    TF_MAIN_TICK_MS: '2000',
    // Past the tick's bound, so the bound fires first; the stall then frees the line for the next tick's dispatch.
    TF_GITHUB_STALL_MS: '3000',
    TF_REFRESH_MS: '200',
    TF_WATCH_MS: HOUR_MS,
    TF_POLL_MS: HOUR_MS,
    // Another spec's loop on this repo holds the shared runtime folder's socket, and this loop would exit.
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  await expect.poll(() => output, { timeout: 10_000 }).toMatch(/^main: error: .*did not finish.*$/m);
  await expect.poll(() => requestLog(requests.log).filter(isDispatch).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
}, 30_000);
