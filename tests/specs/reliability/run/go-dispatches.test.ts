/**
 * When main is GO, the loop dispatches tests at once, and says why when it doesn't (#1486). Timers are set to an hour, so only the loop's first tick and first poll can dispatch.
 */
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

// Hourly timers, so only the loop's first tick and first poll can dispatch.
const runOnce = async (fixture: string, token: string) => {
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture, requests.log),
    GH_TOKEN: token,
    TF_REFRESH_MS: HOUR_MS,
    TF_WATCH_MS: HOUR_MS,
    TF_POLL_MS: HOUR_MS,
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return { requests, output: () => output };
};

/** The last run is green and over an hour old, and main has new commits. The fixture has no answer for the failing issues, which a GO never needs, so a failed read there must not block the dispatch (#1486). */
test.skip('With main GO and no run in progress, the loop dispatches tests.yml within one tick', async () => {
  const { requests } = await runOnce('state/tests-due', 'gho_go_one_tick');
  const dispatches = () =>
    requestLog(requests.log)
      .filter(isDispatch)
      .map(({ body }) => JSON.parse(body as string));
  await expect.poll(dispatches, { timeout: 15_000 }).toEqual([{ ref: 'main', inputs: { kind: 'plain' } }]);
}, 30_000);

/** tf dispatched on this head moments ago, so this GO skips the dispatch and prints the reason, instead of looking stuck (#1486). */
test.skip('A GO that does not dispatch prints why', async () => {
  const { output } = await runOnce('run/dispatched-recently', 'gho_go_says_why');
  await expect.poll(output, { timeout: 15_000 }).toMatch(/^tf: main: GO did not dispatch: tests\.yml was dispatched on bbb at .+$/m);
}, 30_000);
