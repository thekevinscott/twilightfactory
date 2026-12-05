import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;
interface Cell { isDim: () => number; getFgColor: () => number; getFgColorMode: () => number }
interface Screen { buffer: { active: { getLine: (row: number) => { getCell: (col: number) => Cell | undefined } | undefined } } }

const column = (term: Term, text: string) => term.getByText(text).cells[0]?.col;

// The dot sits two cells left of the row's text. curtaincall's cell style has no dim, so read xterm's cell.
const dotStyle = (term: Term, text: string) => () => {
  const [at] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall exposes xterm's buffer on its private emulator only.
  const cell = at === undefined ? undefined : (term as unknown as { _screen: Screen })._screen.buffer.active.getLine(at.row)?.getCell(at.col - 2);
  return cell === undefined ? undefined : { dim: cell.isDim(), mode: cell.getFgColorMode(), fg: cell.getFgColor() };
};

// 🏷️ is U+1F3F7 and a variation selector, which terminals draw one cell wide where Claude Code counts two (#697, #1011).
test('It shows 🏷️ on an issue with an open pull request, its title in the column of the other rows', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/issue-states', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/🏷️? +● #91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => column(term, '#91 Open and in review')).toBe(column(term, '#90 Open since last week'));
}, 60_000);

test('It dims the dot of an issue with an open pull request as it dims an unclaimed one', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('tf-mod/issue-states', log), GH_TOKEN: 'gho_mod', COLORTERM: 'truecolor' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/◯ #90 Open since last week/)).toBeVisible();
  const unclaimed = dotStyle(term, '#90 Open since last week')();
  await expect.poll(dotStyle(term, '#91 Open and in review')).toEqual(unclaimed);
}, 60_000);
