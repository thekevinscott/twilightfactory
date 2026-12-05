import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// Claude Code's dark theme, drawn in truecolor.
const WARNING = 'ffc107';
const ERROR = 'ff6b80';
const SUCCESS = '4eba65';

type Term = ReturnType<typeof startClaude>;

// The dot sits two cells left of the row's text.
const dotColor = (term: Term, text: string | RegExp) => () => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cell === undefined ? undefined : term._getCharAt(cell.row, cell.col - 2).fg;
};

test('It colors the dot of an issue that needs Kevin as a warning, and the status dot of a failing main as an error', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('tf-mod/needs-kevin', log), GH_TOKEN: 'gho_mod', COLORTERM: 'truecolor' };
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'issue-90', '.worktrees/issue-90'], { cwd, stdio: 'ignore' });
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/🙋 +● #90 Open since last week/)).toBeVisible({ timeout: 15_000 });
  await expect.poll(dotColor(term, '#90 Open since last week')).toBe(WARNING);
  await expect.poll(dotColor(term, /stuck · fixer gave up on #93/)).toBe(ERROR);
}, 60_000);

test('It colors the status dot of a passing main as a success', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', COLORTERM: 'truecolor' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expect.poll(dotColor(term, 'tests running (plain)')).toBe(SUCCESS);
}, 60_000);
