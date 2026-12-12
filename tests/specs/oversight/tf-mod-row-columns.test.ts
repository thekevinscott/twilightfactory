/**
 * Every row of the pane lines up its emoji, dot and text in fixed columns, so the list reads as a table (#961).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const column = (term: ReturnType<typeof startClaude>, text: string | RegExp) => term.getByText(text).cells[0]?.col;

// The spinner holds its first frame, so the robot's row reads the same on every draw.
const start = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod', TF_SPIN_FRAME: '0' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#90 Open since last week/)).toBeVisible({ timeout: 15_000 });
  return term;
};

/** An unclaimed issue leaves its emoji blank and shows an empty dot, yet its dot and text still sit under the status row's. */
test.skip('Each row draws its emoji, then a dot, then its text, each in a column of its own', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/🟢 +● +tests running/)).toBeVisible({ timeout: 15_000 });
  // An unclaimed issue leaves its emoji blank and shows an empty dot.
  await expectTerminal(term.getByText(/◯ #90 Open since last week/)).toBeVisible();
  expect(column(term, /◯ #90/)).toBe(column(term, /● +tests running/));
  expect(column(term, '#90 Open since last week')).toBe(column(term, 'tests running'));
}, 60_000);

/**
 * Starting an agent with `a` turns the dot into a spinner beside a robot. The spinner is held to its first frame, and the
 * title must not shift.
 */
test.skip('The dot spins on a row whose agent is at work', async ({ terminal }) => {
  const term = await start(terminal);
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');
  await expectTerminal(term.getByText(/🤖 +◐ #91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  expect(column(term, '#91 Open and in review')).toBe(column(term, '#90 Open since last week'));
}, 60_000);
