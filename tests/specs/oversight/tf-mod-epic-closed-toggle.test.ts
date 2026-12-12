/** An expanded epic hides its closed sub-issues behind a toggle row (#1834). */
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

/**
 * The pr-pane/epics fixture has epic #120 with open #121 and #122 and closed #123, then plain issue #90. Under an
 * expanded epic, the first row shows or hides its closed sub-issues; collapsing the epic forgets the choice (#1834).
 */
test.skip("An epic's first row toggles its closed sub-issues, and collapsing the epic hides them again", async ({ terminal }) => {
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
  await expectTerminal(term.getByText('show 1 closed')).toBeVisible();
  await expectTerminal(term.getByText('#123')).notToBeVisible();
  const [epic] = term.getByText('#120').cells;
  const [toggle] = term.getByText('show 1 closed').cells;
  const [child] = term.getByText('#121').cells;
  expect(toggle?.row).toBe((epic?.row ?? -2) + 1);
  expect(child?.row).toBe((epic?.row ?? -3) + 2);

  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, 'show 1 closed')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText(/#123 Finished child task/)).toBeVisible();
  await expectTerminal(term.getByText('hide 1 closed')).toBeVisible();

  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).notToBeVisible();
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  await expectTerminal(term.getByText('show 1 closed')).toBeVisible();
  await expectTerminal(term.getByText('#123')).notToBeVisible();
}, 60_000);
