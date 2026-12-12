/**
 * The mod marks each issue row from the session's live agents: the robot for an `issue #N` agent, a spinning dot for
 * any agent working in the issue's worktree. The review site's browser copy of the pane can't read Claude Code's agent
 * list, so tf's loop derives the same list from the agents' state files, which the mod keeps while each subagent runs,
 * and serves it in the pane's one read (#2144). The spec runs `tf run` and reads it with `tf pane --json` (#2370).
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, stdio: 'ignore' });

// Above any pid_max, so no process has it.
const GONE_PID = 2 ** 23;

const stateFile = (repo: string, worktree: string, kind: 'agent' | 'pr', state: object) => {
  const dir = path.join(repo, '.worktrees', worktree, '.state', kind);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(state));
};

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

// tf's loop in a repository whose Claude Code sessions are the units listed in `systemd`, which the stub systemctl reads
// on each ask, so the spec names the session that runs tf by rewriting it.
const loop = async (cwd: string) => {
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, {
    ...process.env,
    ...proxyEnv('pr-pane/recent', log),
    GH_TOKEN: 'gho_loop_pane_live',
    PATH: `${stubBin()}:${process.env.PATH}`,
    TF_SYSTEMD_LOG: systemd,
  });
  const pane = async () =>
    JSON.parse((await promisify(execFile)(cli[0], [...cli.slice(1), 'pane', '--json'], { cwd, env, encoding: 'utf8' })).stdout) as { live?: object[] };
  const runsTf = (pid: number) => writeFileSync(systemd, `--user\n--unit=tf-session-thekevinscott-twilightfactory-${pid}\n\n`);
  return { pane, runsTf };
};

/** One read of the pane answers the session's live agents beside the state, settings and scheduled agents (#2144). */
test.skip("tf's loop serves the session's live agents in the pane's one read", async () => {
  const cwd = gitRepo();
  withAgent(cwd, 'nightly');
  stateFile(cwd, 'issue-5', 'agent', { state: 'working', pid: process.pid, agent: 'a5' });
  const { pane } = await loop(cwd);
  await expect.poll(pane, { timeout: 15_000 }).toMatchObject({
    state: { issues: [{ number: 91 }, { number: 90 }] },
    settings: { 'auto-pickup': false },
    agents: [{ name: 'nightly' }],
    live: [{ description: 'issue #5', cwd: path.join(cwd, '.worktrees', 'issue-5') }],
  });
}, 30_000);

/**
 * An agent counts while its state file says working under a live session's pid: an issue's agent as `issue #N`, a pull
 * request's by its worktree, each with the worktree as its folder. One whose session is gone, or that finished, doesn't.
 * With a session running tf, only its own agents count, as only they are in the mod's list (#2144).
 */
test.skip('The live agents are the working state files of the session that runs tf', async () => {
  const cwd = gitRepo();
  stateFile(cwd, 'issue-5', 'agent', { state: 'working', pid: process.pid, agent: 'a5' });
  stateFile(cwd, 'issue-8', 'pr', { state: 'working', pid: process.pid, agent: 'a8' });
  stateFile(cwd, 'issue-6', 'agent', { state: 'working', pid: GONE_PID, agent: 'a6' });
  stateFile(cwd, 'issue-7', 'agent', { state: 'complete', agent: 'a7' });
  const { pane, runsTf } = await loop(cwd);
  const worktree = (name: string) => path.join(cwd, '.worktrees', name);
  const expected = [
    { description: 'issue #5', cwd: worktree('issue-5') },
    { description: 'pr issue-8', cwd: worktree('issue-8') },
  ];
  const live = async () => (await pane()).live;
  await expect.poll(live, { timeout: 15_000 }).toEqual(expected);
  runsTf(process.pid);
  await expect.poll(live, { timeout: 15_000 }).toEqual(expected);
  // pid 1 is a live session, but none of these agents is its own.
  runsTf(1);
  await expect.poll(live, { timeout: 15_000 }).toEqual([]);
}, 60_000);
