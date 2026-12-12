/**
 * The full-window view of one issue, opened with Enter from the pane, so Kevin can read an issue without leaving tf
 * (#169).
 */
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const highlighted = (term: Term, number: string) => {
  const [cell] = term.getByText(number).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

/** Issue #91 in the pr-pane/issue-view fixture has labels, a long markdown body and one comment. */
const openIssue = async (terminal: TerminalFactory) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/issue-view', env: { GH_TOKEN: 'gho_issue' }, cols: 120, rows: 40 });
  await expectTerminal(term.getByText(/#90\s+●/)).toBeVisible();
  term.keyUp();
  await vi.waitFor(() => {
    if (!highlighted(term, '#91')) {
      throw new Error('#91 is not highlighted');
    }
  });
  term.keyEnter();
  await expectTerminal(term.getByText('What happens')).toBeVisible();
  return term;
};

/** The view shows the title, labels and body with markdown rendered, and covers the chat behind it. */
test.skip('Enter on an issue shows it over the whole window', async ({ terminal }) => {
  const term = await openIssue(terminal);
  await expectTerminal(term.getByText(/#91\s+●\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText('bug, pane')).toBeVisible();
  await expectTerminal(term.getByText('bold words')).toBeVisible();
  await expectTerminal(term.getByText('**bold words**')).notToBeVisible();
  await expectTerminal(term.getByText('## What happens')).notToBeVisible();
  await expectTerminal(term.getByText('Open since last week')).notToBeVisible();
});

/** A body longer than the window scrolls with Page Down and Up, down to the comments and back to the top. */
test.skip('The issue scrolls with the keyboard down to its comments', async ({ terminal }) => {
  const term = await openIssue(terminal);
  await expectTerminal(term.getByText('Last line of the body')).notToBeVisible();
  for (let i = 0; i < 4; i += 1) {
    term.write('\x1b[6~');
  }
  await expectTerminal(term.getByText('Last line of the body')).toBeVisible();
  await expectTerminal(term.getByText('thekevinscott')).toBeVisible();
  await expectTerminal(term.getByText('Looks right to me')).toBeVisible();
  await expectTerminal(term.getByText('What happens')).notToBeVisible();
  for (let i = 0; i < 80; i += 1) {
    term.keyUp();
  }
  await expectTerminal(term.getByText('What happens')).toBeVisible();
});

/** Leaving the view keeps Kevin's place in the list, so he can step to the next issue. */
test.skip('Esc goes back to the pane with the same row selected', async ({ terminal }) => {
  const term = await openIssue(terminal);
  term.keyEscape();
  await expectTerminal(term.getByText('What happens')).notToBeVisible();
  await expect.poll(() => highlighted(term, '#91')).toBe(true);
  term.keyUp();
  await expect.poll(() => highlighted(term, '#90')).toBe(true);
});
