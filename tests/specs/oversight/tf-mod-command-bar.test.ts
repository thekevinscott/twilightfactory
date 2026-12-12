/** The command bar shows the keys that work on the ringed issue row (#978). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const BAR = 'a start an agent';

// The focus ring draws its row in reverse video. Read cell by cell: curtaincall's getByText counts 🏷️'s variation selector
// as a column of its own, so its columns run one right on #91's row (#1011).
const ringedText = (term: ReturnType<typeof startClaude>, row: number) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  Array.from({ length: 160 }, (_, col) => term._getCharAt(row, col))
    .filter(cell => cell.reverse)
    .map(cell => cell.data)
    .join('')
    .trim();
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => Array.from({ length: 40 }, (_, row) => ringedText(term, row)).includes(text);

/**
 * The bar shows only while the ring is on the list, so it never lists keys that do nothing where the ring is (#978).
 */
test.skip('It shows the keys for the ringed issue row on the pane bottom row, and hides them off the list', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText(BAR).cells).toEqual([]);
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  await expectTerminal(term.getByText(BAR)).toBeVisible();
  // Up from the list's first row puts the ring on the status row.
  term.write('\x1b[A');
  await expect.poll(() => term.getByText(BAR).cells).toEqual([]);
}, 60_000);

/** Pull request #92 closes #91, so no agent can start on it and the bar must not offer a (#978). */
test.skip('It leaves a off the bar for an issue row an agent cannot start on', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view-open-pr', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  expect(term.getByText(BAR).cells).toEqual([]);
}, 60_000);
