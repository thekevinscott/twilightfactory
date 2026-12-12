/** A click on an issue row selects it without opening it (#873). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, clickable, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// A plain left click, press then release, on the first cell of `text`.
const click = (term: Term, text: string) => {
  const [{ row, col }] = term.getByText(text).cells;
  term.write(`\x1b[<0;${col + 1};${row + 1}M`);
  term.write(`\x1b[<0;${col + 1};${row + 1}m`);
};

/**
 * ctrl+x tab gives the pane the keys first, since a click on a pane that lacks them only hands them over. The fixture
 * lists epic #120 first and plain issue #90 last; clicks are reported only in fullscreen (#873).
 */
test.skip('A click on an issue row moves the ring to it and stays on the list', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics', CLAUDE_CODE_NO_FLICKER: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('#90 A plain issue')).toBeVisible({ timeout: 15_000 });
  const seenAt = Date.now();
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  await clickable(seenAt);
  click(term, '#90 A plain issue');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  // An opened issue would take the list off the pane, so Up and back on the list's rows show the click opened nothing.
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  expect(term.getByText('Esc back').cells).toEqual([]);
  term.write('\r');
  await expectTerminal(term.getByText('Esc back')).toBeVisible({ timeout: 15_000 });
});
