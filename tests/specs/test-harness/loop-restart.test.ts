/**
 * A spec that says GitHub changed gets a new loop of its own (#2180).
 */
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';

// The `tf run` processes working in `cwd`.
const loopsIn = (cwd: string) =>
  readdirSync('/proc')
    .filter(pid => /^\d+$/.test(pid))
    .filter(pid => {
      try {
        return readlinkSync(`/proc/${pid}/cwd`) === cwd && readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').at(-2) === 'run';
      } catch {
        return false;
      }
    });

/**
 * The old loop, left running beside the new one, found its socket gone and took the path back before the new loop
 * listened. The new loop then saw a loop answering and exited, so once the old one was killed the mod's pane said
 * "tf's loop did not answer" (#2180). Past the old loop's check of its socket, every 5 seconds, the new loop still runs.
 */
test('The new loop keeps running once a spec says GitHub changed', async () => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  startLoop(cwd, { ...process.env, ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_harness' });
  const before = new Set(loopsIn(cwd));
  githubChanged(log);
  await sleep(6000);
  expect(loopsIn(cwd).filter(pid => !before.has(pid))).toHaveLength(1);
}, 60_000);
