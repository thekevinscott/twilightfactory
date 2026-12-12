/** No agent starts on an epic from the pane (#1028). */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const BAR = 'a start an agent';

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

/**
 * The pr-pane/epics fixture has open epic #120 with sub-issues. Agents work sub-issues, never the epic, so a there
 * makes no worktree (#1028).
 */
test.skip("It leaves a off the bar on an epic's row, and a there starts no agent", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics' }, cols: 160, cwd });
  await expectTerminal(term.getByText(/#120 Nest the pane/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  expect(term.getByText(BAR).cells).toEqual([]);
  term.write('a');
  // a on an epic claims it (#1134); its toast shows the key was handled.
  await expectTerminal(term.getByText(/tf: (?:claimed #120|couldn't claim #120|#120 not claimed)/)).toBeVisible({ timeout: 15_000 });
  expect(existsSync(path.join(cwd, '.worktrees/issue-120'))).toBe(false);
}, 60_000);
