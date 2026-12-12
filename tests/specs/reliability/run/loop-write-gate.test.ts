/**
 * The review site's address alone is enough to act from it (#3228). tf once took a write only from a page that had
 * opened a keyed link, so a page opened at the plain address, or at another name for the same machine, failed every
 * action (#2148). What stays is the check that a write comes from the site's own page: a page on another site may not
 * post to the loop. The spec reaches the loop's port through `tf review-server` and its socket through `tf set`.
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
 * tf prints the site's plain address. A write sent there with no cookie goes through, from the site's own page or with
 * no page at all, and one whose page sits on another site is refused and changes nothing. The site serves no key.
 */
test.skip('The review site takes a write at its plain address, and not from a page on another site', async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('run/go-plain', log), GH_TOKEN: 'gho_write_gate' });
  const tf = (...args: string[]) => promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' });
  const site = await serve(cwd, env);
  const write = (name: string, headers: Record<string, string> = {}) =>
    fetch(`${site}api/settings?key=${name}&value=1`, { method: 'POST', headers }).then(response => response.status);

  expect(site).toMatch(/^http:\/\/[^/]+\/$/);
  await expect.poll(() => write('plain').catch(() => undefined)).toBe(200);
  await tf('set', 'mod', '1');
  expect(await write('page', { origin: new URL(site).origin })).toBe(200);
  expect(await write('stranger', { origin: 'http://elsewhere.example' })).toBe(403);
  expect(JSON.parse((await tf('settings', '--json')).stdout)).toEqual({ 'auto-pickup': false, mod: 1, page: 1, plain: 1 });

  expect((await fetch(`${site}api/key`)).status).toBe(404);
}, 30_000);
