/** tf's loop after a failed GitHub sign-in (#1384). */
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

/** The first device-flow sign-in expires and the second succeeds. The issue machines must start then, not only on a first sign-in that worked (#1384). */
test.skip('A claimed issue gets its agent once sign-in succeeds after a failed first try', async () => {
  const { log } = await proxyRequests();
  const { GH_TOKEN: _gh, GITHUB_TOKEN: _github, ...outer } = process.env;
  const env = {
    ...outer,
    ...proxyEnv('run/sign-in-retry', log),
    XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')),
    GH_CONFIG_DIR: mkdtempSync(path.join(tmpdir(), 'tf-gh-')),
    TF_GITHUB_CLIENT_ID: 'Iv1.fixtureclientid',
    TF_REFRESH_MS: '200',
    TF_WATCH_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const signedIn = () => requestLog(log).some(({ authorization }) => authorization?.includes('gho_signedin') ?? false);
  await expect.poll(signedIn, { timeout: 20_000, interval: 200 }).toBe(true);
  await expect.poll(() => output, { timeout: 10_000, interval: 200 }).toMatch(/^agent: start .*"kind":"issue","number":12\b/m);
}, 40_000);
