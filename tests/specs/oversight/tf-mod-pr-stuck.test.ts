/**
 * A pull request GitHub has blocked for hours shows as stuck in its issue's row (#1274).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * Pull request #92 has auto-merge on and its required check passing, yet GitHub has blocked it for hours (#1274). Its cell
 * shows a fixed label, never GitHub's reason (#835).
 */
test.skip('It labels a stuck pull request stuck', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/pr-stuck', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 Open and in review.*#92 stuck/)).toBeVisible({ timeout: 15_000 });
}, 60_000);
