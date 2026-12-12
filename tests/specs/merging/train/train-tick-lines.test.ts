/**
 * `tf run --ticks` prints a line each time one of its machines finishes a tick, so a spec can wait for ticks to end
 * rather than sleep or count GitHub reads (#2757). Driven through `tf run` against a local origin and fixture GitHub.
 */
import { spawn } from 'node:child_process';
import { expect, onTestFinished, test } from 'vitest';
import { feeder, github, repos } from './train-loop.ts';

/**
 * The loop runs until the train machine has finished two ticks. Both lines print, the first before the second, and the
 * spec learns of each from the loop's output alone, with no timer of its own.
 */
test.skip('With --ticks, tf run prints a line for each finished train tick, so two ticks show as tick: train 1 then tick: train 2', async () => {
  const { checkout, heads } = repos([12]);
  const fixture = github([feeder(12, heads[12] ?? '')]);
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture.dir, requests.log),
    GH_TOKEN: 'gho_ticks',
    XDG_RUNTIME_DIR: runtimeDir(),
    TF_WATCH_MS: '500',
    TF_REFRESH_MS: '1000',
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], { cwd: checkout, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  await expect.poll(() => output, { timeout: 30_000 }).toMatch(/^tick: train 2$/m);
  const lines = output.split('\n').filter(line => line.startsWith('tick: train '));
  expect(lines.slice(0, 2)).toEqual(['tick: train 1', 'tick: train 2']);
}, 60_000);
