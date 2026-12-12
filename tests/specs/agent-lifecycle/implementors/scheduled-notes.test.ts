/**
 * Every scheduled agent is told it has agents/<name>/notes/, committed with its work, to use if it wants (#1360). Read
 * through `tf prompt agent` (#2370).
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// The scheduled agent's task, as the loop gives it, from a repo whose agents/<name>/ holds it.
const prompt = async (name: string) => {
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, 'agents', name), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', name, 'agent.json'), JSON.stringify({ name, cron: '0 3 * * *', label: name }));
  writeFileSync(path.join(cwd, 'agents', name, 'system.md'), 'Check the pane.\n');
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', 'add', 'agents'], { cwd });
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', 'commit', '-q', '-m', 'agents'], { cwd });
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('prompts/issue-and-pr'), GH_TOKEN: 'gho_prompts' });
  return (await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', 'agent', name], { cwd, env, encoding: 'utf8' })).stdout;
};

/** The notes folder is the agent's memory between runs. The prompt names its path and says it is committed, so notes survive the run's worktree. */
test.skip('A scheduled agent is told about its own committed notes folder', async () => {
  const text = await prompt('qa');
  expect(text).toContain('`agents/qa/notes/`');
  expect(text).toMatch(/notes\/`[^\n]*committed/);
}, 60_000);

/** Kevin wanted notes to be optional (#1360). The prompt offers the folder and never says the agent must use it. */
test.skip('The notes folder is offered, not required', async () => {
  const text = await prompt('speed');
  const line = text.split('\n').find(row => row.includes('`agents/speed/notes/`')) ?? '';
  expect(line).toMatch(/if you want/);
  expect(line).not.toMatch(/\bmust\b|\balways\b/i);
}, 60_000);
