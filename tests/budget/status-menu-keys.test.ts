/**
 * Escape and the arrows on the status row and its menu reach the mod in time on a loaded runner (#3369). Claude Code
 * gives a key's hook 50 ms before it passes the key on, so this is a timing budget. It lives here, on a runner of its
 * own: beside the suite's other workers the busy core held more than this spec's own load, and the key went on before
 * the mod's hook ran at all, failing trains that held no cause (#3603).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { vi } from 'vitest';
import { startClaude } from '../claude-code.ts';

const mod = fileURLToPath(new URL('../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The status line under the prompt repeats the status, so only the pane's row, the first, counts.
const ringsStatus = (term: Term) => () => {
  const [first, ...rest] = term.getByText('tests running (plain)').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return first !== undefined && [first, ...rest].filter(({ row }) => row === first.row).every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// What the ring holds on screen, row by row. Read by cell, since ⚙ is two cells wide.
const ringRows = (term: Term) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen's size.
  Array.from({ length: term._rows }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: term._cols }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join('')
      .trim(),
  ).filter(Boolean);

// Only the status row's button `text` is ringed.
const ringsOnly = (term: Term, text: string) => () => ringRows(term).includes(text);

// Waits for `check` after a key, and on a timeout names the key and shows what the ring holds and the screen.
const reach = (term: Term, after: string, check: () => boolean) =>
  vi
    .waitFor(
      () => {
        if (!check()) {
          throw new Error('not yet');
        }
      },
      { timeout: 15_000 },
    )
    .catch(() => {
      // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen.
      throw new Error(`not reached after ${after}; ringed: ${ringRows(term).join(' | ') || 'nothing'}\n${term._getScreenText()}`);
    });

/**
 * Escape and the arrows reach the mod on a loaded runner. Their hooks read the mod's state before they answered, and
 * past Claude Code's 50 ms the key went on: Escape on the menu handed the keys back to the prompt, and Left moved the
 * session to the background. The spec typed Up again when a press seemed lost, which hid it: Kevin loses that press too
 * (#3349, #3369).
 */
test.skip('Escape and Left reach the status row menu on a loaded runner', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, {
    mod,
    env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' },
    cols: 160,
    cwd: gitRepo(),
    loaded: true,
  });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 30_000 });
  term.write('\x18');
  term.write('\t');
  await reach(term, 'ctrl+x tab', holdsFocus(term, '#91 Open and in review'));
  for (let round = 0; round < 3; round += 1) {
    term.write('\x1b[A');
    await reach(term, `Up in round ${round}`, ringsStatus(term));
    term.write('\r');
    await expectTerminal(term.getByText('trigger plain run')).toBeVisible({ timeout: 15_000 });
    term.write('\x1b');
    await expectTerminal(term.getByText('trigger plain run')).notToBeVisible({ timeout: 15_000 });
    await reach(term, `Escape in round ${round}`, ringsStatus(term));
    term.write('\x1b[C');
    await reach(term, `Right in round ${round}`, ringsOnly(term, 'review'));
    term.write('\x1b[D');
    await reach(term, `Left in round ${round}`, ringsStatus(term));
    term.write('\x1b[B');
    await reach(term, `Down in round ${round}`, holdsFocus(term, '#91 Open and in review'));
  }
}, 240_000);
