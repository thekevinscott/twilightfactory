/**
 * `tf release` checks that the commit it was asked to release is still the one on offer, so a confirm made before main
 * moved can't ship the wrong commit (#1538).
 */
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// In release-due, the release on offer is at main's head c…, so a confirm for a…, offered before main moved, is stale.
const STALE = 'a'.repeat(40);

const isRelease = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/releases');

/** A stale sha exits with an error and makes no release request at all. */
test.skip('tf release refuses a commit that is no longer the release on offer, and cuts nothing', async () => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  // Only tf's loop reads the store's releases, so `tf release` asks it (#3397); it waits until the loop offers one.
  const env = startLoop(cwd, {
    ...process.env,
    ...proxyEnv('pr-pane/release-due', log),
    GH_TOKEN: 'gho_release',
    XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')),
  });
  const offered = async () => {
    const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
    return (JSON.parse(stdout) as { release?: { due: boolean } }).release?.due;
  };
  await expect.poll(offered, { timeout: 20_000 }).toBe(true);
  const run = promisify(execFile)(cli[0], [...cli.slice(1), 'release', STALE], { cwd, env, encoding: 'utf8' });
  await expect(run).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("tf: couldn't release: no release due at aaaaaaa") });
  expect(requestLog(log).filter(isRelease)).toEqual([]);
  expect(requestLog(loopLog(log)).filter(isRelease)).toEqual([]);
}, 40_000);
