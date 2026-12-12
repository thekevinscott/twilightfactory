/**
 * The issue view gets one tab per thing tied to the issue: its pull request, the diff, and an agent log only when an
 * agent exists (#939).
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
 * Issue #91 in the claude-code/issue-tabs fixture has pull request #95 and no agent. Number keys switch tabs, and each tab
 * shows only its own content.
 */
test.skip('The issue view has tabs for its pull request and the diff, and none for an agent it lacks (#939)', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-tabs', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('Last line of the body')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('PR #95')).toBeVisible();
  expect(term.getByText('Agent log').cells).toEqual([]);

  term.write('2');
  await expectTerminal(term.getByText('https://github.com/thekevinscott/twilightfactory/pull/95')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('The pane draws markdown now')).toBeVisible();
  await expectTerminal(term.getByText('Merge it once main is green')).toBeVisible();
  expect(term.getByText('Last line of the body').cells).toEqual([]);

  term.write('3');
  await expectTerminal(term.getByText('+export const draw = (text: string) => markdown(text);')).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('The pane draws markdown now').cells).toEqual([]);
});
