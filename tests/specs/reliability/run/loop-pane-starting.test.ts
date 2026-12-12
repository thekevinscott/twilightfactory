/**
 * The mod shows an agent on its row from the moment tf asks for it, before the subagent has started and its state file
 * says working (#1334). The browser's copy of the pane marks rows from the live agents tf's loop reads off the state
 * files (#2144), so the mod notes the ask there too, and the loop counts that agent from then on (#2283). The spec runs
 * `tf run` and reads the pane with `tf pane --json` (#2370).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

// Above any pid_max, so no process has it.
const GONE_PID = 2 ** 23;

const stateFile = (repo: string, worktree: string, kind: 'agent' | 'pr', state: object) => {
  const dir = path.join(repo, '.worktrees', worktree, '.state', kind);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(state));
};

/**
 * A state file not yet working that the mod marks as starting under a live session counts as that session's agent,
 * as the mod's row shows it: an issue's as `issue #N`, a pull request's by its worktree. One marked by a gone session
 * doesn't, and with a session running tf, only its own count (#2283).
 */
test.skip('An agent the mod has asked for counts as live before its state file says working', async () => {
  const cwd = gitRepo();
  stateFile(cwd, 'issue-5', 'agent', { state: 'not-started', tries: 1, starting: process.pid });
  stateFile(cwd, 'issue-8', 'pr', { state: 'complete', tries: 2, starting: process.pid });
  stateFile(cwd, 'issue-6', 'agent', { state: 'not-started', tries: 1, starting: GONE_PID });
  // The stub systemctl lists the sessions in this file on each ask, so rewriting it names the session that runs tf.
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const runsTf = (pid: number) => writeFileSync(systemd, `--user\n--unit=tf-session-thekevinscott-twilightfactory-${pid}\n\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, {
    ...process.env,
    ...proxyEnv('pr-pane/recent', log),
    GH_TOKEN: 'gho_loop_pane_starting',
    PATH: `${stubBin()}:${process.env.PATH}`,
    TF_SYSTEMD_LOG: systemd,
  });
  const live = async () =>
    (JSON.parse((await promisify(execFile)(cli[0], [...cli.slice(1), 'pane', '--json'], { cwd, env, encoding: 'utf8' })).stdout) as { live?: object[] }).live;
  const worktree = (name: string) => path.join(cwd, '.worktrees', name);
  const expected = [
    { description: 'issue #5', cwd: worktree('issue-5') },
    { description: 'pr issue-8', cwd: worktree('issue-8') },
  ];
  await expect.poll(live, { timeout: 15_000 }).toEqual(expected);
  runsTf(process.pid);
  await expect.poll(live, { timeout: 15_000 }).toEqual(expected);
  // pid 1 is a live session, but none of these agents is its own.
  runsTf(1);
  await expect.poll(live, { timeout: 15_000 }).toEqual([]);
}, 60_000);
