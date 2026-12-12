/**
 * tf starts its agents attached, so they end with tf and nothing has to find them later (#461). Each spec runs tf under a shell in a terminal and reads process state from /proc.
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startIssueAgent } from './start-issue-agent.ts';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const asksTheModel = ({ url }: { url: string }) => url.includes('/chat/completions');

// The fields of /proc/<pid>/stat after the command name: state, ppid, pgrp, session, ...
const stat = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ') ?? [];
  } catch {
    return [];
  }
};

// The container has no init to reap orphans, so a killed process can stay a zombie.
const alive = (pid: number) => {
  const [state] = stat(pid);
  return state !== undefined && state !== 'Z';
};

const childrenOf = (parent: number) =>
  readdirSync('/proc')
    .filter(name => /^\d+$/.test(name))
    .map(Number)
    .filter(pid => stat(pid)[1] === String(parent));

const commandOf = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  } catch {
    return '';
  }
};

// tf runs under a shell that outlives it, as from a terminal, so tf leads no session and its death sends no SIGHUP.
// The fake model's every turn runs `sleep 5`, so the issue agent's runner keeps running.
const startTfWithAgent = async (terminal: Parameters<typeof startTf>[0]) => {
  const requests = await proxyRequests();
  const env = proxyEnv('subagents/working', requests.log);
  const shell = `${cli.join(' ')} pi; sleep 60`;
  const term = terminal(`env -C ${gitRepo()} bash -c '${shell}'`, {
    cols: 120,
    rows: 40,
    env: { ...env, GH_TOKEN: 'gho_issue_agent_start', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50', TF_REFRESH_MS: '200' },
  });
  await startIssueAgent(term);
  await requests.next(asksTheModel);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall keeps the pty private.
  const shellPid = (term as unknown as { _child: { pid: number } })._child.pid;
  let tf = 0;
  let runner = 0;
  await vi.waitFor(
    () => {
      [tf = 0] = childrenOf(shellPid);
      runner = childrenOf(tf).find(pid => commandOf(pid).includes('subagent-runner')) ?? 0;
      if (runner === 0) {
        throw new Error('tf has started no runner yet');
      }
    },
    { timeout: 15_000 },
  );
  return { term, tf, runner };
};

/** A runner in tf's session gets the same signals tf does. A detached one would outlive tf and keep spending model turns. */
test.skip('It starts its agents in its own session, not detached from it', async ({ terminal }) => {
  const { tf, runner } = await startTfWithAgent(terminal);
  expect(stat(runner)[3]).toBe(stat(tf)[3]);
}, 45_000);

/** Quitting with Ctrl+C twice is the normal exit. The runner must go with tf. */
test.skip('Its agents end when tf quits', async ({ terminal }) => {
  const { term, tf, runner } = await startTfWithAgent(terminal);
  term.keyCtrlC();
  term.keyCtrlC();
  await expect.poll(() => alive(tf), { timeout: 15_000 }).toBe(false);
  await expect.poll(() => alive(runner)).toBe(false);
}, 45_000);

/** A SIGINT sent from outside tf must take the runners down too. */
test.skip('Its agents end when tf gets SIGINT', async ({ terminal }) => {
  const { tf, runner } = await startTfWithAgent(terminal);
  process.kill(tf, 'SIGINT');
  await expect.poll(() => alive(tf), { timeout: 15_000 }).toBe(false);
  await expect.poll(() => alive(runner)).toBe(false);
}, 45_000);

/** SIGKILL gives tf no chance to clean up, so the runner must end on its own when tf dies. */
test.skip('Its agents end when tf is killed with SIGKILL', async ({ terminal }) => {
  const { tf, runner } = await startTfWithAgent(terminal);
  process.kill(tf, 'SIGKILL');
  await expect.poll(() => alive(runner)).toBe(false);
}, 45_000);
