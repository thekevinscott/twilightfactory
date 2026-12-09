/**
 * A spec that says GitHub changed gets a new loop of its own (#2180).
 */
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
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
 * "tf's loop did not answer" (#2180). Only the new loop may run once the restart returns.
 */
test('Only the new loop runs once a spec says GitHub changed', async () => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  startLoop(cwd, { ...process.env, ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_harness' });
  expect(loopsIn(cwd)).toHaveLength(1);
  githubChanged(log);
  expect(loopsIn(cwd)).toHaveLength(1);
}, 60_000);
