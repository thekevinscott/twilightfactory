/**
 * tf's loop takes writes on its localhost port only from the review site's own user (#2148). Anyone who reaches that
 * port, or the review site that proxies to it, could otherwise close issues or start agents under the bot's token. The
 * loop's Unix socket, which only its user can open, hands out the key, and the port takes a write only with it. The spec
 * reaches the port through `tf review-server` and the socket through `tf set` (#2370).
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const serve = (cwd: string, env: Record<string, string | undefined>) => {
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

/**
 * A write on the port without the key is refused and changes nothing. The same write over the socket goes through, as
 * the mod's do, and on the port it goes through with the key the socket gives in a cookie. The port never gives the key.
 */
test("tf's loop takes a write on its port only with the key its socket gives", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('run/go-plain', log), GH_TOKEN: 'gho_write_gate' });
  const tf = (...args: string[]) => promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' });
  const url = await serve(cwd, env);
  const key = /\/k\/(?<key>[0-9a-f]+)\/$/.exec(url)?.groups?.key ?? '';
  const site = url.replace(/k\/[0-9a-f]+\/$/, '');
  const write = (name: string, headers: Record<string, string> = {}) =>
    fetch(`${site}api/settings?key=${name}&value=1`, { method: 'POST', headers }).then(response => response.status);

  await expect.poll(() => write('stranger').catch(() => undefined)).toBe(403);
  await tf('set', 'mod', '1');
  expect(key).toMatch(/^[0-9a-f]{32,}$/);
  expect(await write('site', { cookie: `tf-review=${key}` })).toBe(200);
  expect(await write('guess', { cookie: `tf-review=${'0'.repeat(64)}` })).toBe(403);
  expect(JSON.parse((await tf('settings', '--json')).stdout)).toEqual({ 'auto-pickup': false, mod: 1, site: 1 });

  expect((await fetch(`${site}api/key`)).status).toBe(404);
}, 30_000);
