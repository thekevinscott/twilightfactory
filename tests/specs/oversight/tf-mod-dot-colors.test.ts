/** The colours of the status dots on the pane's rows, in Claude Code's dark theme (#992). */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// Claude Code's dark theme, drawn in truecolor.
const WARNING = 'ffc107';
const SUCCESS = '4eba65';
const SUGGESTION = 'b1b9f9';

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The dot sits two cells left of the row's text.
const dotColor = (term: Term, text: string | RegExp) => () => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cell === undefined ? undefined : term._getCharAt(cell.row, cell.col - 2).fg;
};

/**
 * An issue waiting on Kevin stands out in the warning colour. The fixer never waits on Kevin, so main's status dot has
 * no waiting colour (#1481).
 */
test.skip('It colors the dot of an issue that needs Kevin as a warning', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('tf-mod/needs-kevin', log), GH_TOKEN: 'gho_mod', COLORTERM: 'truecolor' };
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'issue-90', '.worktrees/issue-90'], { cwd, stdio: 'ignore' });
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/🙋 +● #90 Open since last week/)).toBeVisible({ timeout: 15_000 });
  await expect.poll(dotColor(term, '#90 Open since last week')).toBe(WARNING);
}, 60_000);

/** Tests running on main is a healthy state, so its dot reads as success, not a warning (#992). */
test.skip('It colors the full status dot while tests run on main as a success', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', COLORTERM: 'truecolor' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expect.poll(dotColor(term, 'tests running (plain)')).toBe(SUCCESS);
}, 60_000);

/** An agent at work takes the accent blue, apart from both success and warning (#992). */
test.skip('It colors the spinning dot of an agent at work in the accent blue', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod', TF_SPIN_FRAME: '0', COLORTERM: 'truecolor' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');
  await expectTerminal(term.getByText(/🤖 +◐ #91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expect.poll(dotColor(term, '#91 Open and in review')).toBe(SUGGESTION);
}, 60_000);
