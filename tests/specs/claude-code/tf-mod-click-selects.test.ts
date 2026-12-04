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

// The pr-pane/epics fixture: epic #120 first, plain issue #90 last. Claude Code reports clicks only in fullscreen.
// ctrl+x tab gives the pane the keys first, as a click on a pane that lacks them only hands them over.
test('A click on an issue row moves the ring to it and stays on the list', async ({ terminal }) => {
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
  // Claude Code can drop a click that lands just after the pane takes the keys; a click only selects, so clicking again is safe.
  await expect
    .poll(
      async () => {
        if (!holdsFocus(term, '#90 A plain issue')()) { await click(term, '#90 A plain issue'); }
        return holdsFocus(term, '#90 A plain issue')();
      },
      { interval: 500, timeout: 10_000 },
    )
    .toBe(true);
  // An opened issue loads its detail first; give it the time it takes to draw.
  await sleep(2000);
  expect(term.getByText('Esc back').cells).toEqual([]);
  expect(holdsFocus(term, '#90 A plain issue')()).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('Esc back')).toBeVisible({ timeout: 15_000 });
});
