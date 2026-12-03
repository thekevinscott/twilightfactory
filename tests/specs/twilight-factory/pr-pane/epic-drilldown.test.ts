import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const highlighted = (term: Term, number: string) => {
  const [cell] = term.getByText(number).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

const openEpic = async (term: Term, epic: string) => {
  await expectTerminal(term.getByText(epic)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await vi.waitFor(() => {
    if (!highlighted(term, epic)) { throw new Error(`${epic} is not highlighted`); }
  });
  term.keyEnter();
};

// The pr-pane/epics fixture: epic #120 with sub-issues #121 and #122 (open) and #123 (closed).
test("An epic's drilldown lists its sub-issues with their state and the epic's progress", async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/epics', env: { GH_TOKEN: 'gho_epics' }, cols: 120, rows: 40 });
  await openEpic(term, '#120');
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).toBeVisible();
  await expectTerminal(term.getByText(/Sub-issues\s+1\/3/)).toBeVisible();
  await expectTerminal(term.getByText(/#121\s+●\s+First child task/)).toBeVisible();
  await expectTerminal(term.getByText(/#122\s+●\s+Second child task/)).toBeVisible();
  await expectTerminal(term.getByText(/#123\s+✅\s+Finished child task/)).toBeVisible();
});

test("A sub-issue's drilldown has no sub-issue list", async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/epics', env: { GH_TOKEN: 'gho_epics' }, cols: 120, rows: 40 });
  await openEpic(term, '#120');
  // The drilldown lists #121 too, so it has to be open before Escape and closed before the pane's #121 is waited on.
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).toBeVisible();
  term.keyEscape();
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).notToBeVisible();
  term.keyRight();
  await expectTerminal(term.getByText(/#121\s+●\s+First child task/)).toBeVisible();
  term.keyDown();
  await expect.poll(() => highlighted(term, '#121')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('The first child body.')).toBeVisible();
  await expectTerminal(term.getByText('Sub-issues')).notToBeVisible();
});
