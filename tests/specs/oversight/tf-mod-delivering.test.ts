/** An issue row shows delivering between an agent's finish and its pull request (#1316). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * #91's agent finished with a commit and tf has not opened its pull request yet. The row says so, rather than showing
 * neither an agent nor a pull request (#1316).
 */
test.skip('An issue whose finished agent left commits with no pull request yet shows delivering', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', 'commit', '-q', '--allow-empty', '-m', 'fix'], { cwd: dir, stdio: 'ignore' });
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1 }));
  const env = { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 Open and in review.*delivering/)).toBeVisible({ timeout: 15_000 });
}, 60_000);
