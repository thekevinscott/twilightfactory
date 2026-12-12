/** Reading the GitHub owner and name from the checkout's `origin` remote (#1543). Driven through `tf claim` (#2370). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const run = promisify(execFile);

// `tf claim 12 --started` in a checkout whose origin is `origin`: it reads the repository, then adds one label there.
const claimFrom = async (origin: string) => {
  const cwd = gitRepo();
  await run('git', ['remote', 'set-url', 'origin', origin], { cwd });
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('claim/issue', log), GH_TOKEN: 'gho_claim' };
  const result = await run(cli[0], [...cli.slice(1), 'claim', '12', '--started'], { cwd, env, encoding: 'utf8' }).then(
    ({ stderr }) => ({ code: 0, stderr }),
    (error: { code: number; stderr: string }) => ({ code: error.code, stderr: error.stderr }),
  );
  return { ...result, paths: requestLog(log).map(({ url }) => new URL(url).pathname) };
};

/** SSH remotes are the common case on this box, and tf must parse them as well as HTTPS ones. */
test.skip('It finds the repository from an SSH origin', async () => {
  const { paths } = await claimFrom('git@github.com:thekevinscott/twilightfactory.git');
  expect(paths).toEqual(['/repos/thekevinscott/twilightfactory/issues/12/labels']);
}, 60_000);

/** A non-GitHub origin fails with a clear message rather than tf calling GitHub for the wrong repo. */
test.skip('It says so when origin is not GitHub', async () => {
  const { code, stderr, paths } = await claimFrom('git@gitlab.com:thekevinscott/twilightfactory.git');
  expect(code).toBe(1);
  expect(stderr).toContain('origin is not a GitHub repository');
  expect(paths).toEqual([]);
}, 60_000);
