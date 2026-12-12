/**
 * When an agent ends, tf stops every process it left running from its worktree, so nothing an agent started outlives
 * it and holds memory on the box: ten `tf run` loops from one agent's experiments ran for hours after it finished
 * (#3701).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { cpSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

// A detached process that idles until it is stopped, and whether it has exited.
const idler = (cwd: string, ...args: string[]) => {
  const child: ChildProcess = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ...args], { cwd, detached: true, stdio: 'ignore' });
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });
  onTestFinished(() => {
    if (!exited) {
      child.kill('SIGKILL');
    }
  });
  return { exited: () => exited };
};

/**
 * One process runs in the worktree and one was started from a script in it while running elsewhere, the way the
 * leftover loops ran from `/tmp`. Both stop once the agent answers; a process with nothing to do with the worktree
 * keeps running.
 */
test.skip("An agent's end stops the processes it left running from its worktree, and only those", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: [] } }));
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd });
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 1 }));
  const elsewhere = mkdtempSync(path.join(tmpdir(), 'tf-elsewhere-'));
  const inWorktree = idler(dir);
  const fromWorktree = idler(elsewhere, path.join(dir, 'packages/twilight-factory/dist/cli.js'), 'run');
  const unrelated = idler(elsewhere);
  const fifo = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [fifo]);
  const journal = createWriteStream(fifo);
  onTestFinished(() => {
    journal.end();
  });
  const env = { ...proxyEnv('tf-mod/agent-request', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: fifo, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  startClaude(terminal, { mod, env, cols: 160, cwd });
  journal.write(`agent: start ${JSON.stringify({ kind: 'issue', number: 91, dir, stateFile, seen: '2026-12-01T00:00:00Z' })}\n`);
  await vi.waitFor(() => expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'complete' }), { timeout: 20_000 });
  await vi.waitFor(() => expect({ inWorktree: inWorktree.exited(), fromWorktree: fromWorktree.exited() }).toEqual({ inWorktree: true, fromWorktree: true }), {
    timeout: 10_000,
  });
  expect(unrelated.exited()).toBe(false);
}, 60_000);
