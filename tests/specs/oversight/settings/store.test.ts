/**
 * Per-checkout settings live in a gitignored `.twilightfactory/state.json`, read through dirsql (#959). The spec reads
 * and writes them through tf's loop with `tf settings --json` and `tf set` (#2370).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// A checkout with `stored` in its state file, when given, and a loop running on it.
const checkout = async (stored?: object) => {
  const cwd = gitRepo();
  if (stored) {
    mkdirSync(path.join(cwd, '.twilightfactory'));
    writeFileSync(path.join(cwd, '.twilightfactory/state.json'), JSON.stringify(stored));
  }
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('run/go-plain', log), GH_TOKEN: 'gho_settings_store' });
  const tf = async (...args: string[]) => (await promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' })).stdout;
  const settings = async () => JSON.parse(await tf('settings', '--json'));
  return { cwd, tf, settings };
};

/** A fresh checkout has no state file, and every setting reads as its default. */
test.skip('Without .twilightfactory/state.json a setting falls back to its default', async () => {
  const { settings } = await checkout();
  expect(await settings()).toEqual({ 'auto-pickup': false });
}, 30_000);

/** A file that holds other keys still gives the default for a missing one. */
test.skip('A key missing from state.json falls back to its default', async () => {
  const { settings } = await checkout({ other: 1 });
  expect(await settings()).toEqual({ 'auto-pickup': false, other: 1 });
}, 30_000);

/** Values keep their JSON type, so numbers and booleans don't come back as strings. */
test.skip('A key in state.json is read back with its type', async () => {
  const { settings } = await checkout({ theme: 'light', width: 80, muted: true });
  expect(await settings()).toEqual({ 'auto-pickup': false, theme: 'light', width: 80, muted: true });
}, 30_000);

/** Writing one setting keeps the others in the file. */
test.skip('A written setting lands in state.json as a key-value pair and keeps the others', async () => {
  const { cwd, tf, settings } = await checkout();
  await tf('set', 'theme', 'light');
  await tf('set', 'width', '80');
  await expect.poll(() => JSON.parse(readFileSync(path.join(cwd, '.twilightfactory/state.json'), 'utf8'))).toEqual({ theme: 'light', width: 80 });
  expect(await settings()).toMatchObject({ theme: 'light', width: 80 });
}, 30_000);

/** The file holds one checkout's choices and must never be committed. */
test.skip('.twilightfactory/ is gitignored', () => {
  const gitignore = readFileSync(new URL('../../../../.gitignore', import.meta.url), 'utf8');
  expect(gitignore.split('\n')).toContain('.twilightfactory/');
});
