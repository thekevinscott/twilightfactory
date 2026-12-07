import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// The plain run failed on aaa. Main's head bbb has the tree of fix branch fff, whose own run passed (#498, #820).
test("It doesn't rerun main when its head is the latest fix's code and that fix's run passed", async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/fix-passed'), GH_TOKEN: 'gho_state' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  expect(JSON.parse(stdout).main.state).toBe('STOP');
});
