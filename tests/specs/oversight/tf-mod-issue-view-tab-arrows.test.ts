/**
 * Left and right arrows switch tabs in the issue view, as well as the number keys (#1019).
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const RIGHT = '\x1b[C';
const LEFT = '\x1b[D';
const BODY = 'Last line of the body';
const PR_BODY = 'The pane draws markdown now';
const DIFF_LINE = '+export const draw = (text: string) => markdown(text);';

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

/**
 * Issue #91 in the claude-code/issue-tabs fixture has pull request #95 and no agent, so its tabs are Issue, PR and Diff.
 * Right past the last tab stays on Diff rather than wrapping or leaving the view.
 */
test('Right and left move between an issue view’s tabs, stopping at the last (#1019)', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-tabs', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText(BODY)).toBeVisible({ timeout: 15_000 });

  term.write(RIGHT);
  await expectTerminal(term.getByText(PR_BODY)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText(BODY).cells).toEqual([]);

  term.write(RIGHT);
  await expectTerminal(term.getByText(DIFF_LINE)).toBeVisible({ timeout: 15_000 });

  term.write(RIGHT);
  await sleep(1000);
  await expectTerminal(term.getByText(DIFF_LINE)).toBeVisible();

  term.write(LEFT);
  await expectTerminal(term.getByText(PR_BODY)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText(DIFF_LINE).cells).toEqual([]);

  term.write(LEFT);
  await expectTerminal(term.getByText(BODY)).toBeVisible({ timeout: 15_000 });
}, 60_000);
