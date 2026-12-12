/** The status row for a failing main whose fixer once asked Kevin (#612). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * The fixer never waits on Kevin (#1481): an old comment where tf asked him on the failing issue leaves the row at
 * fixing.
 */
test.skip('It says fixing in the status row even where tf once asked Kevin on the red issue', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('tf-mod/fixer-asked', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('fixing #93')).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('waiting on Kevin').cells).toEqual([]);
});
