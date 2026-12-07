import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// Each open issue is closed by a run-ci pull request whose own tests.yml run is in progress (#91), failed (#93)
// or passed (#95), with no agent at work on any of them (#891).
test("It heads an issue with its fix pull request's own CI: running, failed, passed", async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/fix-ci'), GH_TOKEN: 'gho_state' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  const icons = Object.fromEntries(JSON.parse(stdout).issues.map(({ number, icon }) => [number, icon]));
  expect(icons).toMatchObject({ 91: '⏳', 93: '❌', 95: '🚀' });
});
