/**
 * The issue view puts its tabs at the top and shows the issue's title and byline only on the Issue tab (#994).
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

const firstRow = (term: ReturnType<typeof startClaude>, text: string) => Math.min(...term.getByText(text).cells.map(({ row }) => row));

/**
 * Issue #91 in the claude-code/issue-tabs fixture is by thekevinbot, labeled bug, with pull request #95 open. On the PR
 * tab the issue's byline would describe the wrong thing, so it goes.
 */
test.skip('The issue view draws its tabs above the issue title and byline, which show only on the Issue tab (#994)', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-tabs', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('Last line of the body')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('thekevinbot · bug')).toBeVisible();
  expect(firstRow(term, 'PR #95')).toBeLessThan(firstRow(term, 'thekevinbot · bug'));

  term.write('2');
  await expectTerminal(term.getByText('https://github.com/thekevinscott/twilightfactory/pull/95')).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('thekevinbot · bug').cells).toEqual([]);
});
