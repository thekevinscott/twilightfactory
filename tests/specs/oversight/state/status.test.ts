/** `tf status`: the text the chat reads to answer "what's going on" (#543). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** The same lines Pi's tf_status tool returns, read from the loop with no write to GitHub. */
test.skip('It prints the state, the open issues, the pull requests and the runs on main', async () => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('chat-context/repo', log), GH_TOKEN: 'gho_status' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'status'], { cwd, env, encoding: 'utf8' });
  expect(stdout).toMatch(/^State: \S+/m);
  expect(stdout).toContain('Open issues:\n  #55 "Fixture issue" [red] https://github.com/thekevinscott/twilightfactory/issues/55');
  expect(stdout).toContain('  #101 open "Open fixture pull request" by thekevinbot from fixture-open');
  expect(stdout).toContain('  plain in_progress 1234567 2026-11-24T11:00:00Z');
  expect(requestLog(log).filter(request => request.method !== 'GET')).toEqual([]);
});
