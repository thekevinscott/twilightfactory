import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { watchAgentEnds } from '../../../../packages/twilight-factory/src/agent-ends.ts';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) { stop(); }
});

// A checkout with an issue agent's state file in each of `count` worktrees.
const checkout = (count: number) => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-dirsql-'));
  const files = Array.from({ length: count }, (_, n) => {
    const file = path.join(root, `.worktrees/issue-${n + 1}/.state/agent/agent.json`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ state: 'working' }));
    return file;
  });
  return { root, files };
};

const threads = () => readdirSync('/proc/self/task').length;

// #1214: each dirsql instance runs a thread of its own, so one instance for the checkout adds none per watch.
test("Watching sixteen agents' state files in one checkout starts no more threads than watching one", async () => {
  const { files } = checkout(16);
  const [first, ...rest] = files;
  stops.push(await watchAgentEnds(first as string, () => undefined));
  await sleep(500);
  const one = threads();
  for (const file of rest) { stops.push(await watchAgentEnds(file, () => undefined)); }
  await sleep(500);
  expect(threads() - one).toBeLessThan(4);
});

test('Of several watched state files in one checkout, only the one that turns complete calls back', async () => {
  const { files } = checkout(3);
  const ended: number[] = [];
  for (const [n, file] of files.entries()) { stops.push(await watchAgentEnds(file, () => { ended.push(n); })); }
  writeFileSync(files[1] as string, JSON.stringify({ state: 'complete' }));
  await vi.waitFor(() => expect(ended).toEqual([1]), { timeout: 5000 });
  await sleep(500);
  expect(ended).toEqual([1]);
});
