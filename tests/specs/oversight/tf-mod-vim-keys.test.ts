/**
 * The pane takes vim's motion keys as well as the arrows (#709).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The pr-pane/epics fixture: epic #120 with sub-issues #121, #122 and #123, then plain issue #90.
// ctrl+x tab gives the pane the keys on the epic; e expands it (#1030).
const expanded = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane \(1\/3\)/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#120 Nest the pane')()) {
      throw new Error('#120 does not hold the ring');
    }
  });
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  return term;
};

/**
 * Uses the pr-pane/epics fixture with epic #120 expanded. The row that toggles closed sub-issues sits first under the epic
 * (#1834), so j stops there before #121.
 */
test.skip('j and k move the ring down and up the pane, as the arrows do', async ({ terminal }) => {
  const term = await expanded(terminal);
  // The row that toggles closed sub-issues sits first under the epic (#1834).
  term.write('j');
  await expect.poll(holdsFocus(term, 'show 1 closed')).toBe(true);
  term.write('j');
  await expect.poll(holdsFocus(term, '#121 First child task')).toBe(true);
  term.write('j');
  await expect.poll(holdsFocus(term, '#122 Second child task')).toBe(true);
  term.write('k');
  await expect.poll(holdsFocus(term, '#121 First child task')).toBe(true);
});

/** G lands on plain issue #90, the last row, and g returns to epic #120 at the top. */
test.skip('G jumps the ring to the last row of the pane and g back to the first', async ({ terminal }) => {
  const term = await expanded(terminal);
  term.write('G');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  term.write('g');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
});
