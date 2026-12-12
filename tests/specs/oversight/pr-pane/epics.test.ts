/**
 * Epics in the pane: collapsed by default with their progress, opened with Right and Left, and drilled into with
 * Enter. Sub-issues nest under their epic so a big epic doesn't flood the list (#309).
 */
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

// The pr-pane/epics fixture: plain issue #90, and epic #120 with sub-issues #121 and #122 (open) and #123 (closed).
const ROWS = ['#90', '#120', '#121', '#122', '#123'];

const highlighted = (term: Term) =>
  ROWS.filter(number => {
    const [cell] = term.getByText(number).cells;
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
    return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
  });

const onEpic = async (terminal: TerminalFactory) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/epics', env: { GH_TOKEN: 'gho_epics' }, cols: 120, rows: 40 });
  await expectTerminal(term.getByText(/#120\s+●.*Nest the pane\s+1\/3/)).toBeVisible();
  term.keyUp();
  await vi.waitFor(() => {
    if (highlighted(term).join() !== '#120') {
      throw new Error('#120 is not highlighted');
    }
  });
  return term;
};

const expanded = async (terminal: TerminalFactory) => {
  const term = await onEpic(terminal);
  term.keyRight();
  await expectTerminal(term.getByText(/#121\s+●\s+First child task/)).toBeVisible();
  return term;
};

/**
 * A collapsed epic shows its count of closed sub-issues, and its children stay off the top level so the list stays
 * short.
 */
test.skip('An epic starts collapsed with its progress, and its sub-issues are not top-level rows', async ({ terminal }) => {
  const term = await onEpic(terminal);
  await expectTerminal(term.getByText(/#90\s+●\s+A plain issue/)).toBeVisible();
  await expectTerminal(term.getByText('#121')).notToBeVisible();
  await expectTerminal(term.getByText('#122')).notToBeVisible();
  await expectTerminal(term.getByText('#123')).notToBeVisible();
});

/** Expanded children sit one row below the epic and further right, and the highlight stays on the epic. */
test.skip('Right expands an epic to show its sub-issues indented under it', async ({ terminal }) => {
  const term = await expanded(terminal);
  await expectTerminal(term.getByText(/#122\s+●\s+Second child task/)).toBeVisible();
  await expectTerminal(term.getByText(/#123\s+✅\s+Finished child task/)).toBeVisible();
  const [epic] = term.getByText('#120').cells;
  const [child] = term.getByText('#121').cells;
  expect(child?.col).toBeGreaterThan(epic?.col ?? Number.POSITIVE_INFINITY);
  expect(child?.row).toBe((epic?.row ?? -2) + 1);
  expect(highlighted(term)).toEqual(['#120']);
});

/** Left undoes Right, with the highlight left on the epic. */
test.skip('Left collapses an expanded epic', async ({ terminal }) => {
  const term = await expanded(terminal);
  term.keyLeft();
  await expectTerminal(term.getByText('#121')).notToBeVisible();
  expect(highlighted(term)).toEqual(['#120']);
});

/** Left from a child moves the highlight to its epic without collapsing it, so the way back up is one key. */
test.skip('Left on a sub-issue jumps to its epic', async ({ terminal }) => {
  const term = await expanded(terminal);
  term.keyDown();
  term.keyDown();
  await expect.poll(() => highlighted(term)).toEqual(['#122']);
  term.keyLeft();
  await expect.poll(() => highlighted(term)).toEqual(['#120']);
  await expectTerminal(term.getByText('#122')).toBeVisible();
});

/** Enter and Right do different things: Enter opens the epic, and the tree is unchanged after Esc. */
test.skip('Enter on a collapsed epic opens its drilldown and does not expand it', async ({ terminal }) => {
  const term = await onEpic(terminal);
  term.keyEnter();
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).toBeVisible();
  term.keyEscape();
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).notToBeVisible();
  await expect.poll(() => highlighted(term)).toEqual(['#120']);
  await expectTerminal(term.getByText('#121')).notToBeVisible();
});

/** Opening and closing the drilldown leaves an expanded epic expanded. */
test.skip('Enter on an expanded epic opens its drilldown and does not collapse it', async ({ terminal }) => {
  const term = await expanded(terminal);
  term.keyEnter();
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).toBeVisible();
  term.keyEscape();
  await expect.poll(() => highlighted(term)).toEqual(['#120']);
  await expectTerminal(term.getByText('#121')).toBeVisible();
});

/** Enter on a child opens the child's own view, not its epic's. */
test.skip('Enter on a sub-issue opens that issue', async ({ terminal }) => {
  const term = await expanded(terminal);
  term.keyDown();
  await expect.poll(() => highlighted(term)).toEqual(['#121']);
  term.keyEnter();
  await expectTerminal(term.getByText('The first child body.')).toBeVisible();
});
