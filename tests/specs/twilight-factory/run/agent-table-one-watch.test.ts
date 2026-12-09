/** tf keeps one dirsql watch on agent state files for the life of the process (#1236). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { agentTable, closeAgentTable } from '../../../../packages/twilight-factory/src/agent-table.ts';
import { database } from '../../../../packages/twilight-factory/src/dirsql.ts';

const opened: string[] = [];
afterEach(() => {
  for (const cwd of opened.splice(0)) {
    closeAgentTable(cwd);
  }
});

const open = (cwd: string) => {
  opened.push(cwd);
  return agentTable(cwd);
};

/** Closing a listener drops its subscription, not the watch (#1236). A table opened and closed three times still delivers the next agent's end, through the first watch. */
test('Agent ends reach a listener through one dirsql watch, however often the agent table opens and closes', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-one-watch-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const files = [1, 2].map(n => {
    const file = path.join(root, `.worktrees/issue-${n}/.state/agent/agent.json`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ state: 'working' }));
    return file;
  });
  const watch = vi.spyOn(database(root), 'watch');
  for (let n = 0; n < 3; n += 1) {
    const dir = path.join(root, `dir-${n}`);
    mkdirSync(dir);
    (await open(dir)).onEnd(() => undefined);
    closeAgentTable(dir);
  }
  const ended: string[] = [];
  (await open(root)).onEnd(({ worktree }) => {
    ended.push(worktree);
  });
  writeFileSync(files[1] as string, JSON.stringify({ state: 'complete' }));
  await vi.waitFor(() => expect(ended).toEqual(['issue-2']), { timeout: 5000 });
  expect(watch).toHaveBeenCalledTimes(1);
});
