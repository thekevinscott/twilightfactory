/**
 * A rule separates the status row from the issue table, without costing the table a row (#1105).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const text = (term: ReturnType<typeof startClaude>, row: number) => term.getBuffer()[row]?.join('') ?? '';

/**
 * The claude-code/issue-table fixture: #91, #90 and #89, so the list draws its header row. The pane grows by the rule's
 * row, so the last issue keeps its place under the others.
 */
test.skip("A rule sits between the status row and the table's header row, and the pane still shows every row (#1105)", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-table', log), GH_TOKEN: 'gho_mod' }, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('#89 Open with a pull request')).toBeVisible({ timeout: 15_000 });

  const top = term.getByText('#91 Open and in review').cells[0]?.row ?? 0;
  expect(text(term, top - 1)).toMatch(/Issue.*PR/);
  expect(text(term, top - 2)).toMatch(/─{100,}/);
  expect(text(term, top - 3)).toMatch(/release/);
  // The pane grows by the rule's row, so the last issue keeps its place under the others.
  expect(term.getByText('#89 Open with a pull request').cells[0]?.row).toBe(top + 2);
}, 60_000);
