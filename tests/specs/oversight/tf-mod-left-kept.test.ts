/**
 * The mod keeps the left arrow from Claude Code across the pane. Passed on to Claude Code, left backgrounds the session and
 * the pane goes with it (#947).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';
import { repo } from './review/review-repos.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// Each row's text in reverse video. Read by cell, since an emoji on a row is two cells wide.
const ringed = (term: Term) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

// Passed on to Claude Code, left backgrounds the session and the pane goes with it (#947). Keys land in order, so the
// next key's effect on the pane shows Left was handled.
const LEFT = '\x1b[D';

/**
 * The pr-pane/epics fixture: epic #120 with sub-issues #121 and #122, then plain issue #90. Left keeps the ring on the
 * epic, where e expands it (#1030); the row that toggles closed sub-issues sits first under the epic and #123 stays hidden
 * (#1834).
 */
test.skip('Left keeps the pane on an epic, a sub-issue and a plain issue row', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  // Left keeps the ring on the epic, where e expands it (#1030).
  term.write(LEFT);
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  // The row that toggles closed sub-issues sits first under the epic, and #123 stays hidden (#1834).
  term.write('\x1b[B');
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#121 First child task')).toBe(true);
  term.write(LEFT);
  term.write('\x1b[B');
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  term.write(LEFT);
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#122 Second child task')).toBe(true);
  await expectTerminal(term.getByText('#90 A plain issue')).toBeVisible();
}, 60_000);

/**
 * Issue #91 in the claude-code/issue-tabs fixture has pull request #95 open on its branch. Left here means back, and the
 * pane must survive it.
 */
test.skip('Left in the issue view goes back to the list and keeps the pane', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-tabs', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('Last line of the body')).toBeVisible({ timeout: 15_000 });
  term.write(LEFT);
  await expectTerminal(term.getByText('Last line of the body')).notToBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('#91 Open and in review')).toBeVisible();
}, 60_000);

/** The review button on the status row opens a local review server; left there must not close the pane or the server's URL. */
test.skip('Left in the review keeps the review shown', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: repo().dir });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review$/));
  term.write('\r');
  await expectTerminal(term.getByText(/http:\/\/localhost:\d+\//)).toBeVisible({ timeout: 15_000 });
  // Enter on back, where the review puts the ring, closes it back to the status row only if Left kept both.
  term.write(LEFT);
  term.write('\r');
  await expectTerminal(term.getByText(/http:\/\/localhost:\d+\//)).notToBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 15_000 });
}, 60_000);
