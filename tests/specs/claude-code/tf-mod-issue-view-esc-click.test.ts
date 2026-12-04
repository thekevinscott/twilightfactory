import { setTimeout as sleep } from 'node:timers/promises';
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

// Claude Code drops a click that lands right after the view redraws; 300 ms was enough locally.
const click = async (term: ReturnType<typeof startClaude>, text: string) => {
  const [{ row, col }] = term.getByText(text).cells;
  await sleep(1000);
  term.click(row, col);
};

// Claude Code reports clicks to a mod only in the fullscreen layout.
test('Clicking the Esc back hint in the issue view goes back to the list (#874)', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_NO_FLICKER: '1' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('Last line of the body')).toBeVisible({ timeout: 15_000 });
  await click(term, 'Esc back');
  await expect.poll(() => term.getByText('Esc back').cells, { timeout: 15_000 }).toEqual([]);
  expect(term.getByText('Last line of the body').cells).toEqual([]);
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
});
