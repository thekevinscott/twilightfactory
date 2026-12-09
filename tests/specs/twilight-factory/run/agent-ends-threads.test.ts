/**
 * The agent table's file watch must not starve other work in the process. A loop watching many agents once blocked tf's process checks (#1209).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import { agentTable, closeAgentTable } from '../../../../packages/twilight-factory/src/agent-table.ts';
import { alive } from '../../../../packages/twilight-factory/src/agent-worktree.ts';

const repos: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    closeAgentTable(repo);
  }
});

const HUNG = Symbol('hung');

/** The loop watches every agent's state file, and `tf state` checks each agent worktree for a live process (#1209). Sixteen agents end at once, and the check must still answer within 3s. */
test("Checking an agent worktree for a process answers while the loop watches many agents' state files", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-agent-end-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  repos.push(repo);
  const files = Array.from({ length: 16 }, (_, n) => {
    const dir = path.join(repo, '.worktrees', `issue-${n + 1}`, '.state', 'agent');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'agent.json');
    writeFileSync(file, '{"state":"working"}');
    return file;
  });
  (await agentTable(repo)).onEnd(() => undefined);
  for (const file of files) {
    writeFileSync(file, '{"state":"complete"}');
  }
  const worktree = mkdtempSync(path.join(tmpdir(), 'tf-worktree-'));
  expect(await Promise.race([alive(worktree), sleep(3000, HUNG)])).toBe(false);
});
