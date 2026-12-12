/**
 * Specs can speed up tf's clock from outside tf, with libfaketime preloaded into the process they start, so a spec need not
 * wait real seconds on tf's ticks and polls and no spec reaches into tf's timers (#3656, #2367).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';

const repo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fast-clock-repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git'], { cwd: dir });
  writeFileSync(path.join(dir, '.twilightfactory.toml'), 'refresh_ms = 2000\n');
  return dir;
};

const fastClock = (rate: number) => ({
  LD_PRELOAD: '/usr/lib/x86_64-linux-gnu/faketime/libfaketimeMT.so.1',
  FAKETIME: `+0 x${rate}`,
  FAKETIME_DONT_RESET: '1',
});

/**
 * Main's statuses are read once per refresh, so ten reads are ten refreshes. At two seconds each they take twenty real
 * seconds, past the window this spec gives them; on a clock ten times as fast they take two (#3656).
 */
test('a sped-up clock makes tf refresh sooner', async () => {
  const requests = await proxyRequests();
  runTf({ fixture: 'state/tests-due', log: requests.log, cwd: repo(), env: { GH_TOKEN: 'gho_footer', ...fastClock(10) } });
  let reads = 0;
  const refreshed = await Promise.race([
    requests
      .next(({ method, url }) => {
        if (method === 'GET' && url.includes('/commits/bbb/statuses')) {
          reads += 1;
        }
        return reads === 10;
      })
      .then(() => true),
    sleep(10_000, false),
  ]);
  expect(refreshed).toBe(true);
});
