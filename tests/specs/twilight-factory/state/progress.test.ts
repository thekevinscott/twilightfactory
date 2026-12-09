/** Progress of a tests run on main in `tf state` (#1026). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const state = async (fixture: string) => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture), GH_TOKEN: 'gho_state' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  return JSON.parse(stdout);
};

/** Each shard reports `tests progress (<k>/<n>)` on the run's head commit (#1024). tf adds them up, with the names of failed tests, so the pane shows one count. */
test("It sums a running tests run's progress across its shards", async () => {
  const { main } = await state('state/progress');
  expect(main.running).toBe('plain');
  expect(main.progress).toEqual({ done: 55, total: 200, failed: ['It shows help', 'It lists the issues', 'It merges by default'] });
});

/** A run with no progress checks has no `progress` key at all, not a zero count. */
test('It shows no progress for a running tests run with no progress checks', async () => {
  const { main } = await state('state/progress-none');
  expect(main).toEqual({ state: 'STOP', running: 'plain', label: 'tests running (plain)', tone: 'green' });
});
