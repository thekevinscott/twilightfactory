/** The status row shows a refused test dispatch on main (#1343). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * main's head carries tf's error mark from a refused dispatch, so the row says so in place of "tests due", with a
 * fixed label and never GitHub's message (#1343, #835).
 */
test.skip('It shows a failed dispatch of tests on the status row in place of tests due', async ({ terminal }) => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('run/dispatch-failed', log), GH_TOKEN: 'gho_mod', TZ: 'UTC' }, cols: 160, cwd });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/tests dispatch failed/)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('tests due').cells).toEqual([]);
  expect(term.getByText('workflow_dispatch').cells).toEqual([]);
});
