/**
 * Only the oldest Claude Code session in a repository writes; later ones show read-only (#623).
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { afterEach, expect } from 'vitest';
import { startClaude, stubBin } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const loops: ChildProcess[] = [];
afterEach(() => {
  for (const child of loops.splice(0)) {
    child.kill('SIGKILL');
  }
});

const answered = async (ready: () => boolean, tries = 150): Promise<void> => {
  if (tries === 0 || ready()) {
    return;
  }
  await sleep(100);
  return answered(ready, tries - 1);
};

// tf's loop, which the stub systemd-run never starts, answering before a Claude Code session starts beside
// it. `others` are the pids of sessions already open in the repository.
const startWithLoop = async (terminal: Parameters<typeof startClaude>[0], others: number[]) => {
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  writeFileSync(systemd, others.map(pid => `--user\n--unit=tf-session-thekevinscott-twilightfactory-${pid}\n\n`).join(''));
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const env = {
    ...proxyEnv('pr-pane/recent', log),
    GH_TOKEN: 'gho_mod',
    TF_SYSTEMD_LOG: systemd,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  const loopEnv = { ...process.env, ...env, PATH: `${stubBin()}:${process.env.PATH}` };
  loops.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: loopEnv, stdio: 'ignore' }));
  await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env: loopEnv }).status === 0);
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  return term;
};

/** A second session that also wrote would race the first on GitHub and on agents. */
test('It shows read-only while an older Claude Code session in the repository is the active one', async ({ terminal }) => {
  const term = await startWithLoop(terminal, [1]);
  await expectTerminal(term.getByText('read-only: another session is active')).toBeVisible();
});

/** With no older session open, the pane drops the read-only label and acts. */
test('It writes when it is the oldest Claude Code session in the repository', async ({ terminal }) => {
  const term = await startWithLoop(terminal, []);
  expect(term.getByText('read-only').cells).toEqual([]);
});
