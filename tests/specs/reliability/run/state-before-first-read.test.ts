/** Reads that reach tf's loop before it has read GitHub once (#1667). The spec asks a `tf run` the moment its socket listens (#2370). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** The socket listens before the loop's first read, and a state built then failed with "not held", so `tf state` right after start said it could not read GitHub (#1667). State and issue reads now wait for the first read. */
test.skip("a state read that arrives before the loop's first read waits for it", async () => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_state_before_first_read' });
  const tf = (...args: string[]) => promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' });
  const [state, issue] = await Promise.all([tf('state', '--json'), tf('issue', '90', '--json')]);
  expect(JSON.parse(state.stdout)).toMatchObject({ issues: [{ number: 91 }, { number: 90 }] });
  expect(JSON.parse(issue.stdout)).toMatchObject({ number: 90, title: 'Open since last week' });
}, 30_000);
