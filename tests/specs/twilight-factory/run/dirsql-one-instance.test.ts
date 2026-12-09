/**
 * tf opens one dirsql instance per checkout and shares it. Each instance runs a thread of its own, and one per caller ran the process out of threads (#1209, #1214).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { agentTable, closeAgentTable } from '../../../../packages/twilight-factory/src/agent-table.ts';
import { settings } from '../../../../packages/twilight-factory/src/settings.ts';

const opened: string[] = [];
afterEach(() => {
  for (const cwd of opened.splice(0)) {
    closeAgentTable(cwd);
  }
});

// A checkout with an issue agent's state file in each of `count` worktrees.
const checkout = (count: number) => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-dirsql-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const files = Array.from({ length: count }, (_, n) => {
    const file = path.join(root, `.worktrees/issue-${n + 1}/.state/agent/agent.json`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ state: 'working' }));
    return file;
  });
  return { root, files };
};

const open = (cwd: string) => {
  opened.push(cwd);
  return agentTable(cwd);
};

const threads = () => readdirSync('/proc/self/task').length;

/** Each dirsql instance runs a thread of its own, so tf opens one per checkout, wherever in it a caller stands (#1214). */
test('Opening the agent table from sixteen folders of one checkout starts no more threads than from one', async () => {
  const { root } = checkout(1);
  await open(root);
  await sleep(500);
  const one = threads();
  for (let n = 0; n < 16; n += 1) {
    const dir = path.join(root, `dir-${n}`);
    mkdirSync(dir);
    await open(dir);
  }
  await sleep(500);
  expect(threads() - one).toBeLessThan(4);
});

/** Three agents share the checkout's one watch. Only the agent that finished is reported, so tf doesn't deliver work for agents still running. */
test('Of several agent state files in one checkout, only the one that turns complete calls back', async () => {
  const { root, files } = checkout(3);
  const ended: string[] = [];
  (await open(root)).onEnd(({ worktree }) => {
    ended.push(worktree);
  });
  writeFileSync(files[1] as string, JSON.stringify({ state: 'complete' }));
  await vi.waitFor(() => expect(ended).toEqual(['issue-2']), { timeout: 5000 });
  await sleep(500);
  expect(ended).toEqual(['issue-2']);
});

/** Settings in `.twilightfactory/state.json` read through the same instance the agent table opened, with no second one. */
test("A checkout's settings read through the instance its agent table opened", async () => {
  const { root } = checkout(1);
  mkdirSync(path.join(root, '.twilightfactory'));
  writeFileSync(path.join(root, '.twilightfactory/state.json'), JSON.stringify({ autoPickup: true }));
  await open(root);
  expect(await settings(root)).toEqual({ autoPickup: true });
});
