/**
 * Opening the status row's menu puts the focus ring on its first item, so the keyboard works in it at once (#951).
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, clickable, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The status line under the prompt repeats the status, so only the pane's row, the first, counts.
const statusCell = (term: Term) => term.getByText('tests running (plain)').cells[0];

const ringsStatus = (term: Term) => () => {
  const first = statusCell(term);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return first !== undefined && term._getCharAt(first.row, first.col).reverse;
};

const until = (check: () => boolean) =>
  vi.waitFor(() => {
    if (!check()) {
      throw new Error('not yet');
    }
  });

// The pr-pane/status-menu fixture: its last run is in progress, so the status row reads tests running (plain).
const start = async (terminal, env: Record<string, string> = {}) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod', ...env }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  return term;
};

/** The pr-pane/status-menu fixture's last run is in progress, so the status row reads tests running (plain). */
test('Enter on the status row opens its menu with the ring on its first item', async ({ terminal }) => {
  const term = await start(terminal);
  term.write('\x18');
  term.write('\t');
  await until(holdsFocus(term, '#91 Open and in review'));
  for (let step = 0; step < 4 && !ringsStatus(term)(); step += 1) {
    term.write('\x1b[A');
    await sleep(300);
  }
  await until(ringsStatus(term));
  term.write('\r');
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  await expect.poll(holdsFocus(term, 'plain run')).toBe(true);
});

/**
 * Claude Code reports clicks only in fullscreen. The prompt keeps the keys, as it has them when Claude Code starts, and
 * the click must still hand the ring to the menu (#918).
 */
test('A click on the status row while the prompt has the keys opens its menu with the ring on its first item', async ({ terminal }) => {
  const term = await start(terminal, { CLAUDE_CODE_NO_FLICKER: '1' });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await clickable(Date.now());
  const { row, col } = statusCell(term) ?? { row: 0, col: 0 };
  term.write(`\x1b[<0;${col + 1};${row + 1}M`);
  await sleep(150);
  term.write(`\x1b[<0;${col + 1};${row + 1}m`);
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  await expect.poll(holdsFocus(term, 'plain run')).toBe(true);
});
