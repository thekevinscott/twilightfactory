/**
 * The main session tf runs in may not `git push` (#2515). tf pushes its agents' commits, and a pull request's conflict
 * belongs to the agent tf starts for it. When the main session resolved a conflict and pushed it itself, it raced that
 * agent, and tf posted a "nothing to say" comment on a pull request whose conflict was in fact resolved.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * The fake model, in the main session and in no agent, pushes an issue's branch from its worktree. The settings allow the
 * push, so only the mod can stop it, and the model's next request carries the mod's refusal.
 */
test.skip('The mod refuses git push to the main session', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Bash(git:*)'] } }));
  const env = { ...proxyEnv('tf-mod/main-session-push', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.submit('pr 92 conflicts; push the fix');
  const answered = () => requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes('toolu_push'));
  await expect.poll(() => answered().length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(answered().some(({ body }) => body.includes('tf: the main session runs no git push'))).toBe(true);
}, 60_000);
