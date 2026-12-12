/** The pane's label for `main` when it fails (#1576). Read from `tf state --json` (#2370). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** Main failed and no failing-main issue is open, so nothing is fixing it. The label says only failing, not fixing (#1576). */
test.skip('Main failing with no failing-main issue open does not read as fixing', async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_failing' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  const { label } = JSON.parse(stdout).main;
  expect(label).not.toMatch(/fixing/);
  expect(label).toBe('failing');
}, 60_000);
