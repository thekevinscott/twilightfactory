import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

// #1118: tf runs its loop in a checkout of any repository, here thekevinbot/sample-repo, and never reaches for its own.
const run = async (fixture: string) => {
  const requests = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, requests.log), GH_TOKEN: 'gho_sample_repo' };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo('thekevinbot/sample-repo'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  return requests;
};

const ownRepo = (log: string) =>
  requestLog(log)
    .map(({ url }) => url)
    .filter(url => url.includes('thekevinscott/twilightfactory'));

test('It dispatches the tests on main of the repository it runs in', async () => {
  const requests = await run('run/sample-repo-due');
  const dispatch = await requests.next(
    ({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinbot/sample-repo/actions/workflows/tests.yml/dispatches'),
  );
  expect(JSON.parse(dispatch.body as string)).toEqual({ ref: 'main', inputs: { kind: 'plain' } });
  expect(ownRepo(requests.log)).toEqual([]);
});

test('It files the red claim issue on the repository it runs in', async () => {
  const requests = await run('run/sample-repo-red');
  const filed = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinbot/sample-repo/issues'));
  const issue = JSON.parse(filed.body as string);
  expect(issue.labels).toEqual(['red', 'claim']);
  expect(issue.body).toContain('https://github.com/thekevinbot/sample-repo/actions/runs/7');
  expect(ownRepo(requests.log)).toEqual([]);
});

test('It turns on auto-merge for an open pull request of the repository it runs in', async () => {
  const requests = await run('run/sample-repo-pr');
  const mutation = await requests.next(
    ({ method, url, body }) => method === 'POST' && url.endsWith('/graphql') && String(body).includes('enablePullRequestAutoMerge'),
  );
  expect(JSON.parse(mutation.body as string).variables).toEqual({ pullRequestId: 'PR_node35', mergeMethod: 'MERGE' });
  expect(ownRepo(requests.log)).toEqual([]);
});
