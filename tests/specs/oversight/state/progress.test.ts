/** Progress of a tests run on main in `tf state` (#1026), read from tf's local copy of the run's check runs (#3395). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const loop = (fixture: string) => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture), GH_TOKEN: 'gho_state' });
  return async () => {
    const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
    return JSON.parse(stdout).main;
  };
};

/**
 * Each shard reports `tests progress (<k>/<n>)` on the run's head commit (#1024). tf adds them up, with the names of
 * failed tests, so the pane shows one count. The loop copies the check runs into its store and `tf state` reads them
 * from there, so it sends no read of its own to GitHub (#3395); the copy fills shortly after the loop starts.
 */
test.skip("It sums a running tests run's progress across its shards", async () => {
  const main = loop('state/progress');
  await expect
    .poll(async () => (await main()).progress, { timeout: 30_000, interval: 500 })
    .toEqual({ done: 55, total: 200, failed: ['It shows help', 'It lists the issues', 'It merges by default'] });
  expect((await main()).running).toBe('plain');
});

/** A run with no progress checks has no `progress` key at all, not a zero count. */
test.skip('It shows no progress for a running tests run with no progress checks', async () => {
  const main = loop('state/progress-none');
  expect(await main()).toEqual({ state: 'STOP', running: 'plain', label: 'tests running (plain)', tone: 'green' });
});
