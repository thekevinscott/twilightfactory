/**
 * Auto-pickup is a setting of its own, listed even before it is set, so the settings popover can toggle it (#1084). `tf settings
 * --json` asks tf's loop, which holds the one dirsql instance, so each spec starts one (#1474).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const listed = async (cwd: string) => {
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('run/go-plain', log), GH_TOKEN: 'gho_settings' });
  return JSON.parse((await promisify(execFile)(cli[0], [...cli.slice(1), 'settings', '--json'], { cwd, env, encoding: 'utf8' })).stdout);
};

const checkout = () => gitRepo();

/** An unset auto-pickup reads as off, so tf never starts agents on its own until Kevin turns it on. */
test.skip('Before it is set, auto-pickup is listed as off', async () => {
  expect(await listed(checkout())).toEqual({ 'auto-pickup': false });
}, 30_000);

/** A stored value comes back as stored, next to the other settings in the same file. */
test.skip('A stored auto-pickup is listed as stored, beside the other settings', async () => {
  const root = checkout();
  mkdirSync(path.join(root, '.twilightfactory'));
  writeFileSync(path.join(root, '.twilightfactory/state.json'), JSON.stringify({ theme: 'light', 'auto-pickup': true }));
  expect(await listed(root)).toEqual({ 'auto-pickup': true, theme: 'light' });
}, 30_000);
