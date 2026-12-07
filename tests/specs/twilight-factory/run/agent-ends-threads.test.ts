import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import { watchAgentEnds } from '../../../../packages/twilight-factory/src/agent-ends.ts';
import { alive } from '../../../../packages/twilight-factory/src/agent-worktree.ts';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) { stop(); }
});

const HUNG = Symbol('hung');

// #1209: the loop watches every agent's state file, and `tf state` checks each agent worktree for a live process.
test("Checking an agent worktree for a process answers while the loop watches many agents' state files", async () => {
  for (let n = 0; n < 16; n += 1) {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'tf-agent-end-')), 'agent.json');
    writeFileSync(file, '{}');
    stops.push(await watchAgentEnds(file, () => undefined));
  }
  const worktree = mkdtempSync(path.join(tmpdir(), 'tf-worktree-'));
  expect(await Promise.race([alive(worktree), sleep(3000, HUNG)])).toBe(false);
});
