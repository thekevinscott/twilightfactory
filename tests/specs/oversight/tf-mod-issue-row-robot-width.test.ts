/** Rows with a robot stay aligned when the terminal draws the emoji one column wide (#697). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const column = (term: ReturnType<typeof startClaude>, text: string) => term.getByText(text).cells[0]?.col;

/**
 * Some terminals draw 🤖 one column wide where Claude Code counts two; Unicode 6's table stands in for one. Rows drawn
 * after the emoji then land a column off and leave stray characters. 84 columns is too narrow for Claude Code to seat
 * the pane unasked, so /twilightfactory opens it (#697).
 */
test.skip('It keeps the robot row title in the column of the other rows when the terminal draws the robot narrow', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-row-robot-long', log), GH_TOKEN: 'gho_mod' }, cols: 84, cwd: gitRepo() });
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall sets the width table on its private emulator only.
  (term as unknown as { _screen: { unicode: { activeVersion: string } } })._screen.unicode.activeVersion = '6';
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  term.submit('/twilightfactory');
  await expectTerminal(term.getByText(/tests running/)).toBeVisible({ timeout: 15_000 });
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#91 Worktree'), { timeout: 15_000 }).toBe(true);
  term.write('a');
  await expectTerminal(term.getByText(/🤖 +[◐◓◑◒] #91 Worktree/)).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => column(term, '#91 Worktree')).toBe(column(term, '#90 Open'));
}, 60_000);
