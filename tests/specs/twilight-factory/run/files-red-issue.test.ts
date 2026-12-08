import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

// #780: the system machine's FILE_ISSUE files a `red` + `claim` issue, and the issue machine starts its agent.
test('It files a red claim issue when the last run on main failed and no red issue is open', async () => {
  const requests = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('run/red-main', requests.log), GH_TOKEN: 'gho_run' };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  const filed = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/issues'));
  const issue = JSON.parse(filed.body as string);
  expect(issue.labels).toEqual(['red', 'claim']);
  expect(issue.body).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/7');
});
