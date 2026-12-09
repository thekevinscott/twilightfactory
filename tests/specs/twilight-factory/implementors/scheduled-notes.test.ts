/**
 * Every scheduled agent is told it has agents/<name>/notes/, committed with its work, to use if it wants (#1360).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { scheduledAgentPrompt } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';

const agent = (name: string) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-notes-'));
  mkdirSync(path.join(cwd, 'agents', name), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', name, 'agent.json'), JSON.stringify({ name, cron: '0 3 * * *', label: name }));
  writeFileSync(path.join(cwd, 'agents', name, 'system.md'), 'Check the pane.\n');
  return cwd;
};

/** The notes folder is the agent's memory between runs. The prompt names its path and says it is committed, so notes survive the run's worktree. */
test('A scheduled agent is told about its own committed notes folder', async () => {
  const prompt = await scheduledAgentPrompt(agent('qa'), 'qa');
  expect(prompt).toContain('`agents/qa/notes/`');
  expect(prompt).toMatch(/notes\/`[^\n]*committed/);
});

/** Kevin wanted notes to be optional (#1360). The prompt offers the folder and never says the agent must use it. */
test('The notes folder is offered, not required', async () => {
  const prompt = await scheduledAgentPrompt(agent('speed'), 'speed');
  const line = prompt.split('\n').find(text => text.includes('`agents/speed/notes/`')) ?? '';
  expect(line).toMatch(/if you want/);
  expect(line).not.toMatch(/\bmust\b|\balways\b/i);
});
