/**
 * The status row's menu opens as a popover over the list instead of pushing it down (#950).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { clockTicks, startClaude } from '../../claude-code.ts';
import { pressUntil } from '../../press-until.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The status line under the prompt repeats the status, so only the pane's row, the first, counts.
const ringsStatus = (term: ReturnType<typeof startClaude>) => () => {
  const [first, ...rest] = term.getByText('tests running (plain)').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return first !== undefined && [first, ...rest].filter(({ row }) => row === first.row).every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const until = (check: () => boolean) =>
  vi.waitFor(() => {
    if (!check()) {
      throw new Error('not yet');
    }
  });

const rowOf = (term: ReturnType<typeof startClaude>, text: string | RegExp) => term.getByText(text).cells[0]?.row;

/** The #90 row keeps its row when the menu opens, so the list doesn't jump under Kevin's eyes. */
test.skip('The status row menu opens as a popover over the list, and the rows under it stay where they are', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd, TF_REFRESH_MS: '300' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#90 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(holdsFocus(term, '#91 Open and in review'));
  await pressUntil(term, '\x1b[A', ringsStatus(term));
  const before = rowOf(term, 'last week');
  term.write('\r');
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  // Two more clock ticks: the mod has moved on past the open, so a resize it asked for has drawn.
  const ticked = clockTicks(systemd);
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(ticked + 1);
  expect(rowOf(term, 'last week')).toBe(before);
});
