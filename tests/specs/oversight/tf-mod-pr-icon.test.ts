/**
 * How an issue row marks an open pull request: a 🏷️ icon and a dimmed dot, with the title still aligned (#1011).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;
interface Cell {
  getChars: () => string;
  isDim: () => number;
  getFgColor: () => number;
  getFgColorMode: () => number;
}
interface Line {
  length: number;
  getCell: (col: number) => Cell | undefined;
}
interface Screen {
  buffer: { active: { getLine: (row: number) => Line | undefined } };
}

// biome-ignore lint/nursery/noDanglingUnderscore: curtaincall exposes xterm's buffer on its private emulator only.
const screenLine = (term: Term, row: number) => (term as unknown as { _screen: Screen })._screen.buffer.active.getLine(row);

// curtaincall counts 🏷️'s variation selector as a column of its own, so find the text in xterm's cells instead.
const cellOf = (term: Term, text: string) => {
  const [at] = term.getByText(text).cells;
  const line = at === undefined ? undefined : screenLine(term, at.row);
  if (at === undefined || line === undefined) {
    return;
  }
  const chars = Array.from({ length: line.length }, (_, col) => {
    const drawn = line.getCell(col)?.getChars() ?? '';
    return drawn.length === 1 ? drawn : ' ';
  }).join('');
  return { row: at.row, col: chars.indexOf(text) };
};

// The dot sits two cells left of the row's text. curtaincall's cell style has no dim, so read xterm's cell.
const dotStyle = (term: Term, text: string) => () => {
  const at = cellOf(term, text);
  const cell = at === undefined ? undefined : screenLine(term, at.row)?.getCell(at.col - 2);
  return cell === undefined ? undefined : { chars: cell.getChars(), dim: cell.isDim(), mode: cell.getFgColorMode(), fg: cell.getFgColor() };
};

/**
 * 🏷️ is U+1F3F7 and a variation selector, which terminals draw one cell wide where Claude Code counts two (#697, #1011).
 * The title must still start in the same column as the other rows.
 */
test.skip('It shows 🏷️ on an issue with an open pull request, its title in the column of the other rows', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/issue-states', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/🏷️? +● #91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => cellOf(term, '#91 Open and in review')?.col).toBe(cellOf(term, '#90 Open since last week')?.col);
}, 60_000);

/** Its dot takes the unclaimed issue's dim and colour; only the character differs. */
test.skip('It dims the dot of an issue with an open pull request as it dims an unclaimed one', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('tf-mod/issue-states', log), GH_TOKEN: 'gho_mod', COLORTERM: 'truecolor' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/◯ #90 Open since last week/)).toBeVisible();
  const { chars: _empty, ...unclaimed } = dotStyle(term, '#90 Open since last week')() ?? {};
  await expect.poll(dotStyle(term, '#91 Open and in review')).toEqual({ chars: '●', ...unclaimed });
}, 60_000);
