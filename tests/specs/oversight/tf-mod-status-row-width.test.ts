/**
 * The status text keeps its column when the terminal draws the status emoji narrower than Claude Code expects (#719).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its element in reverse video.
const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

const column = (term: ReturnType<typeof startClaude>, text: string) => term.getByText(text).cells[0]?.col;

// The whole text of the row a match sits on, read by cell.
const rowOf = (term: ReturnType<typeof startClaude>, text: RegExp) => () => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell.
  return Array.from({ length: COLS }, (_, col) => term._getCharAt(cell?.row ?? 0, col).data).join('');
};

/**
 * Some terminals draw 🟢 one column wide where Claude Code counts two. Unicode 6's table stands in for one. The focus
 * ring's redraws then land a column off and leave stray characters (#719).
 */
test.skip('It keeps the status text in its column when the terminal draws the status emoji narrow', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-row-robot-long', log), GH_TOKEN: 'gho_mod' }, cols: COLS, cwd: gitRepo() });
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall sets the width table on its private emulator only.
  (term as unknown as { _screen: { unicode: { activeVersion: string } } })._screen.unicode.activeVersion = '6';
  await expectTerminal(term.getByText(/tests running/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  expect(column(term, 'tests running')).toBe(column(term, '#90 Open'));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review$/));
  expect(rowOf(term, /tests running/)()).toMatch(/tests running \(plain\) +review\b/);
  expect(column(term, 'tests running')).toBe(column(term, '#90 Open'));
}, 60_000);
