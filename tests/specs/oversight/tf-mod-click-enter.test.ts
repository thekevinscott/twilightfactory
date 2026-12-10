/** Mouse clicks and Enter on the pane's issue list (#969). */
import { setTimeout as sleep } from 'node:timers/promises';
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
const click = async (term: Term, text: string) => {
  const [{ row, col }] = term.getByText(text).cells;
  term.write(`\x1b[<0;${col + 1};${row + 1}M`);
  await sleep(150);
  term.write(`\x1b[<0;${col + 1};${row + 1}m`);
};

/**
 * The pr-pane/epics fixture lists epic #120 first and plain issue #90 last, so Enter opening #90 shows the click moved
 * the selection, not just the ring. Claude Code reports clicks only in fullscreen (#969).
 */
test('Enter after a click on an issue row opens the clicked issue', async ({ terminal }) => {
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
  await click(term, '#90 A plain issue');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('Esc back')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => term.getByText('#90').cells.length > 0, { timeout: 15_000 }).toBe(true);
  expect(term.getByText('#120').cells).toEqual([]);
});
