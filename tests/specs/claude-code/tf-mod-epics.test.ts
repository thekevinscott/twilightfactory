import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The pr-pane/epics fixture: epic #120 with sub-issues #121 and #122 (open) and #123 (closed), then plain issue #90.
const start = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane \(1\/3\)/)).toBeVisible({ timeout: 15_000 });
  return term;
};

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// ctrl+x tab gives the pane the keys, on its first row: the epic.
const onEpic = async (terminal: Parameters<typeof startClaude>[0]) => {
  const term = await start(terminal);
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#120 Nest the pane')()) { throw new Error('#120 does not hold the ring'); }
  });
  return term;
};

// Left onto the epic's disclosure cell, Enter to expand it, and right back onto the epic (#980).
const expanded = async (terminal: Parameters<typeof startClaude>[0]) => {
  const term = await onEpic(terminal);
  term.write('\x1b[D');
  term.write('\r');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  term.write('\x1b[C');
  return term;
};

test('An epic in the pane starts collapsed, with its sub-issues hidden', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText('#90 A plain issue')).toBeVisible();
  await expectTerminal(term.getByText('#121')).notToBeVisible();
  await expectTerminal(term.getByText('#123')).notToBeVisible();
});

test('Enter on an epic\'s disclosure cell expands it to show its sub-issues indented under it', async ({ terminal }) => {
  const term = await expanded(terminal);
  await expectTerminal(term.getByText(/▾ .*#120 Nest the pane/)).toBeVisible();
  await expectTerminal(term.getByText('#122 Second child task')).toBeVisible();
  await expectTerminal(term.getByText(/✓ +● +#123 Finished child task/)).toBeVisible();
  await expectTerminal(term.getByText('#90 A plain issue')).toBeVisible();
  const [epic] = term.getByText('#120').cells;
  const [child] = term.getByText('#121').cells;
  expect(child?.col).toBeGreaterThan(epic?.col ?? Number.POSITIVE_INFINITY);
  expect(child?.row).toBe((epic?.row ?? -2) + 1);
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
});

test('Enter on an expanded epic\'s disclosure cell collapses it', async ({ terminal }) => {
  const term = await expanded(terminal);
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[D');
  await expect.poll(holdsFocus(term, '▾')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('#121')).notToBeVisible();
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane/)).toBeVisible();
  expect(holdsFocus(term, '▸')()).toBe(true);
});

// A sub-issue has no disclosure cell, and left no longer closes its epic (#980).
test('Left on a sub-issue in the pane keeps the ring on it and the epic open', async ({ terminal }) => {
  const term = await expanded(terminal);
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[B');
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#122 Second child task')).toBe(true);
  term.write('\x1b[D');
  await sleep(500);
  expect(holdsFocus(term, '#122 Second child task')()).toBe(true);
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
});

// A newer issue joins the list above the ring, and the loop's journal says GitHub changed (#749). Claude Code keeps the ring at its index, but it stays on #90 (#718), and
// the row above it is still the epic (#693).
test('The ring stays on its row when a newer issue joins the list above it', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = loopJournal();
  const env = { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics', TF_JOURNAL: journal.file };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane \(1\/3\)/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  proxyEnv('pr-pane/epics-newer', log);
  journal.write('changed: issues');
  await expectTerminal(term.getByText('#130 A newer issue')).toBeVisible({ timeout: 15_000 });
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[D');
  term.write('\r');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
}, 60_000);
