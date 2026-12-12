/**
 * tf's loop serves the mod pane's snapshot in one read at /pane, which the review site reaches as /api/pane, so the
 * browser draws from the same reads as the mod: the state with its status row, issue and pull-request rows, epics and
 * failures, plus settings and scheduled agents (#2102). The spec reads it with `tf pane --json` (#2370).
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, stdio: 'ignore' });

// A scheduled agent whose last run is due far ahead, so the loop lists it without running it.
const withAgent = (cwd: string, name: string) => {
  mkdirSync(path.join(cwd, 'agents', name), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', name, 'agent.json'), JSON.stringify({ name, cron: '0 3 * * *' }));
  git(cwd, 'worktree', 'add', '-q', `.worktrees/agent-${name}`, '-b', `agent-${name}`, 'origin/main');
  const state = path.join(cwd, `.worktrees/agent-${name}/.state`);
  mkdirSync(path.join(state, 'scheduled'), { recursive: true });
  writeFileSync(path.join(state, '.gitignore'), '*\n');
  writeFileSync(path.join(state, 'scheduled/agent.json'), JSON.stringify({ state: 'complete', tries: 1, due: '2099-01-01T03:00:00.000Z' }));
};

/** One read answers the state, the settings and the scheduled agents the mod reads, each from its own read (#2102). */
test.skip("tf's loop serves the mod pane's snapshot at /pane", async () => {
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.twilightfactory'));
  writeFileSync(path.join(cwd, '.twilightfactory/state.json'), JSON.stringify({ theme: 'light' }));
  withAgent(cwd, 'nightly');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_loop_pane' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'pane', '--json'], { cwd, env, encoding: 'utf8' });
  expect(JSON.parse(stdout)).toMatchObject({
    state: { issues: [{ number: 91 }, { number: 90 }] },
    settings: { 'auto-pickup': false, theme: 'light' },
    agents: [{ name: 'nightly' }],
  });
}, 30_000);
