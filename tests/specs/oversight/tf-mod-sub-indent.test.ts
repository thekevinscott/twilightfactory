/** Sub-issue rows under one epic line up in one column, however narrow the pane (#2163). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

/**
 * A title too long for the pane cuts short, and the gap before a sub-issue's number used to shrink with it on some rows
 * and not others, so rows under one epic started a column apart. Each sub-issue's number sits the indent's two cells
 * right of its epic's (#2163). 38 columns is narrow enough that the long titles in the fixture cut short, and too
 * narrow for Claude Code to seat the pane unasked, so /twilightfactory opens it.
 */
test.skip("A narrow pane keeps every sub-issue's number two cells right of its epic's", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/sub-indent-long', log), GH_TOKEN: 'gho_epics' }, cols: 38, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  term.submit('/twilightfactory');
  await expectTerminal(term.getByText('#120')).toBeVisible({ timeout: 15_000 });
  // Up walks the ring from the prompt into the list, which ends with the plain issue under the epic.
  await vi.waitFor(
    () => {
      if (!holdsFocus(term, '#120')()) {
        term.write('\x1b[A');
        throw new Error('#120 does not hold the ring');
      }
    },
    { timeout: 15_000, interval: 1000 },
  );
  term.write('e');
  await expectTerminal(term.getByText('#122')).toBeVisible();
  const [epic] = term.getByText('#120').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen.
  const screen = term._getScreenText();
  expect({ child: term.getByText('#121').cells[0]?.col, screen }).toEqual({ child: (epic?.col ?? -9) + 2, screen });
  expect({ child: term.getByText('#122').cells[0]?.col, screen }).toEqual({ child: (epic?.col ?? -9) + 2, screen });
}, 60_000);
