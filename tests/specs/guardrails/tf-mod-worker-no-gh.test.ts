/**
 * The mod refuses `gh` and `git push` to every issue agent, whatever its agent type (#1131).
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
 * The #1124 agent was a general-purpose subagent named `issue #1124`, so tf-worker's own hook never ran on it (#1131). The
 * fake model starts a general-purpose agent described as `issue #91`; only that agent's requests see the refusal, and the
 * main session's gh still runs.
 */
test.skip('The mod refuses gh to an issue agent of any type, and leaves it to the main session', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(
    path.join(cwd, '.claude/settings.json'),
    JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Agent', 'Bash(node:*)', 'Bash(gh:*)'] } }),
  );
  const env = { ...proxyEnv('tf-mod/issue-agent-gh', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.submit('start an agent on 91');
  const refusal = 'tf-worker: no gh and no git push';
  const refused = () => requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes(refusal));
  await expect.poll(() => refused().length, { timeout: 30_000 }).toBeGreaterThan(0);
  // Only the agent's requests carry its task; the main session's gh runs.
  expect(refused().every(({ body }) => body.includes('Work on issue #91.'))).toBe(true);
}, 60_000);
