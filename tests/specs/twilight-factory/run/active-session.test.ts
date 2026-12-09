import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

// Two Claude Code sessions in the repository: pid 1, the oldest process there is, and this test's own.
const session = (pid: number) => `--user\n--unit=tf-session-thekevinscott-twilightfactory-${pid}\n\n`;

const loop = async () => {
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  writeFileSync(systemd, session(1) + session(process.pid));
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const env = {
    ...process.env,
    ...proxyEnv('pr-pane/recent', log),
    GH_TOKEN: 'gho_run',
    PATH: `${stubBin()}:${process.env.PATH}`,
    TF_SYSTEMD_LOG: systemd,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' });
  started.push(child);
  const tf = (...args: string[]) => spawnSync(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' });
  return { tf };
};

test("tf's loop names the oldest live session in the repository the active one", async () => {
  const { tf } = await loop();
  await expect.poll(() => tf('active', '--json').stdout, { timeout: 15_000 }).toBe('{"session":"1"}\n');
});

test("tf's loop honors a write from the active session and refuses one from any other", async () => {
  const { tf } = await loop();
  await expect.poll(() => tf('active', '--json').status, { timeout: 15_000 }).toBe(0);
  expect(tf('write', 'agent', '--session', '1').status).toBe(0);
  const refused = tf('write', 'agent', '--session', String(process.pid));
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain('read-only: session 1 is active');
});

// The mod's x key asks for `close` (#1062).
test("tf's loop honors the close write from the active session", async () => {
  const { tf } = await loop();
  await expect.poll(() => tf('active', '--json').status, { timeout: 15_000 }).toBe(0);
  const close = tf('write', 'close', '--session', '1');
  expect(close.stderr).toBe('');
  expect(close.status).toBe(0);
});
