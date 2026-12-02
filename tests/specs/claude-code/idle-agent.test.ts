import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const issueAgent = fileURLToPath(new URL('../../mods/issue-agent', import.meta.url));

// An agent at work in .worktrees/issue-91 that changes nothing there, as a dead or stuck agent does.
test('It stops an issue agent whose worktree changed nothing for too long', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_REFRESH_MS: '500', TF_HUNG_MS: '2000' };
  const term = startClaude(terminal, { mod, plugins: [issueAgent], env, cols: 160, cwd });
  await expectTerminal(term.getByText('tf: stopped the agent on #91')).toBeVisible({ timeout: 30_000 });
}, 60_000);
