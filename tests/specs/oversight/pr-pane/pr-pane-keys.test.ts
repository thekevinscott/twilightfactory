/**
 * Moving into and around the pane with the keyboard, and back out to the input box, so the pane never traps Kevin's
 * keys (#137).
 */
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

// Rows in the order the pane lists them; see the pr-pane/recent fixture.
const ROWS = ['#90', '#91'];

const highlighted = (term: Term) =>
  ROWS.filter(number => {
    const [cell] = term.getByText(number).cells;
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
    return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
  });

const pane = async (terminal: TerminalFactory) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 });
  await expectTerminal(term.getByText(/#90\s+●/)).toBeVisible();
  return term;
};

/** With focus in the input box, no row looks selected, so it's clear where keys go. */
test.skip('It highlights nothing until the pane has focus', async ({ terminal }) => {
  const term = await pane(terminal);
  expect(highlighted(term)).toEqual([]);
});

/** The newest issue sits next to the input, so Up lands on it first. */
test.skip('Up from an empty input box focuses the pane and highlights the newest open issue, on the bottom row', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
});

/** Up past #90 reaches the status row; see status-menu.test.ts. Here Up and Down step one issue at a time. */
test.skip('Up and down move the highlight', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#90']);
  term.keyDown();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  for (let i = 0; i < ROWS.length - 1; i += 1) {
    term.keyUp();
  }
  await expect.poll(() => highlighted(term)).toEqual(['#90']);
});

/** Esc clears the highlight, and the next keys type into the input box. */
test.skip('Esc gives focus back to the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyEscape();
  await expect.poll(() => highlighted(term)).toEqual([]);
  term.write('typed after escape');
  await expectTerminal(term.getByText('typed after escape')).toBeVisible();
});

/** With text in the box, Up stays with the editor, so the pane doesn't steal keys mid-message. */
test.skip('Up with text in the input box stays in the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.write('hello');
  await expectTerminal(term.getByText('hello')).toBeVisible();
  term.keyUp();
  term.write('X');
  await expectTerminal(term.getByText('Xhello')).toBeVisible();
  expect(highlighted(term)).toEqual([]);
});

/** Down past the newest issue returns to the input box, the way Up came in. */
test.skip('Down from the bottom row gives focus back to the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyDown();
  await expect.poll(() => highlighted(term)).toEqual([]);
  term.write('typed after down');
  await expectTerminal(term.getByText('typed after down')).toBeVisible();
});

/** Kevin can start typing without leaving the pane first, and no keys are lost. */
test.skip('Typing while the pane has focus gives focus back to the input box and types there', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.write('typed from the pane');
  await expectTerminal(term.getByText('typed from the pane')).toBeVisible();
  expect(highlighted(term)).toEqual([]);
});

/** The pane doesn't swallow the quit key. */
test.skip('Ctrl-D while the pane has focus quits, as it does from an empty input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyCtrlD();
  await expectTerminal(term).toHaveExited();
});

/** The double Ctrl-C quit works the same with the pane focused. */
test.skip('Ctrl-C twice while the pane has focus quits, as it does from the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyCtrlC();
  term.keyCtrlC();
  await expectTerminal(term).toHaveExited();
});
