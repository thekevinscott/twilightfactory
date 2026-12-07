import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const state = async (fixture: string, log?: string) => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: 'gho_state' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  return JSON.parse(stdout);
};

test('It prints the main state and the open issues as JSON', async () => {
  const { repo, main, issues } = await state('pr-pane/recent');
  expect(repo).toBe('thekevinscott/twilightfactory');
  expect(main).toEqual({ state: 'STOP', running: 'plain', label: 'tests running (plain)', tone: 'green' });
  expect(issues.map(issue => issue.number)).toEqual([91, 90]);
});

// In tf's screen the same fixture dispatches a run. Reading the state must change nothing.
test('It names a due run without dispatching it', async () => {
  const { log } = await proxyRequests();
  const { main } = await state('state/tests-due', log);
  expect(main.state).toBe('GO');
  expect(requestLog(log).filter(request => request.method !== 'GET')).toEqual([]);
});

test("It reports the issues it couldn't read beside the state it could", async () => {
  const { main, issues, issuesError } = await state('state/tests-due');
  expect(main.state).toBe('GO');
  expect(issues).toEqual([]);
  expect(issuesError).toEqual(expect.any(String));
});
