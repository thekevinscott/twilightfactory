/**
 * A failed tests run on main starts a fixer on the commit it tested, one fixer at a time (#2464). tf files a `red`
 * issue with `claim` for that commit, and the issue's agent is the fixer. While one fixer's issue is open, the next
 * failure waits for it to land.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const isFiled = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/issues');

const runTf = async (fixture: string, token: string) => {
  const requests = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, requests.log), GH_TOKEN: token, XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'ignore'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return { ...requests, output: () => output };
};

/** Main's last run, 7, failed on its head `aaa`, and no fixer is open: tf files the fixer's issue naming that run and commit. */
test.skip('It files a red claim issue for the commit a failed run on main tested', async () => {
  const requests = await runTf('run/red-main', 'gho_main_fixer');
  const filed = () =>
    requestLog(requests.log)
      .filter(isFiled)
      .map(({ body }) => JSON.parse(body as string));
  await expect.poll(() => filed().length, { timeout: 20_000 }).toBe(1);
  const [issue] = filed();
  expect(issue.labels).toEqual(['red', 'claim']);
  expect(issue.title).toContain('aaa');
  expect(issue.body).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/7');
}, 30_000);

/**
 * A fixer for an earlier failure is still open, so the failure on `aaa` waits in the queue and tf files nothing yet. tf
 * prints main's state once its tick has acted, so the spec checks then.
 */
test.skip('It files no second fixer issue while one is open', async () => {
  const requests = await runTf('run/fixer-queued', 'gho_main_fixer_queued');
  await expect.poll(requests.output, { timeout: 20_000 }).toMatch(/^main: /m);
  expect(requestLog(requests.log).filter(isFiled)).toEqual([]);
}, 30_000);
