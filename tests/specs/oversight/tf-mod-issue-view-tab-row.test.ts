/**
 * Layout of the issue view's tab row: tabs share the Esc back row and a rule separates them from the content (#1018).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

/**
 * Issue #91 in the claude-code/issue-tabs fixture has pull request #95 open on its branch. Sharing the row saves a line of
 * a short pane.
 */
test.skip('The issue view draws its tabs on the Esc back row, with a rule under them (#1018)', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-tabs', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('Last line of the body')).toBeVisible({ timeout: 15_000 });

  const [back] = term.getByText('Esc back').cells;
  expect(term.getByText('PR #95').cells[0]?.row).toBe(back?.row);
  const under = term.getBuffer()[(back?.row ?? 0) + 1] ?? [];
  expect(under.slice(back?.col, (back?.col ?? 0) + 100).join('')).toBe('─'.repeat(100));
});
