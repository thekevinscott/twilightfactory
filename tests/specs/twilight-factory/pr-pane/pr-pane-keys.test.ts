import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = ReturnType<typeof startTf>['term'];

// Rows in the order the pane lists them; see the pr-pane/recent fixture.
const ROWS = ['#82', '#83', '#89', '#87', '#85', '#90', '#91'];

const highlighted = (term: Term) =>
  ROWS.filter(number => {
    const [cell] = term.getByText(number).cells;
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
    return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
  });

const pane = async (terminal) => {
  const { term } = startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 });
  await expectTerminal(term.getByText(/#82\s+🟣/)).toBeVisible();
  return term;
};

test('It highlights nothing until the pane has focus', async ({ terminal }) => {
  const term = await pane(terminal);
  expect(highlighted(term)).toEqual([]);
});

test('Up from an empty input box focuses the pane and highlights the newest open issue, on the bottom row', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
});

// Up past #82 reaches the status row; see status-menu.test.ts.
test('Up and down move the highlight', async ({ terminal }) => {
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
  await expect.poll(() => highlighted(term)).toEqual(['#82']);
});

test('Esc gives focus back to the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyEscape();
  await expect.poll(() => highlighted(term)).toEqual([]);
  term.write('typed after escape');
  await expectTerminal(term.getByText('typed after escape')).toBeVisible();
});

test('Up with text in the input box stays in the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.write('hello');
  await expectTerminal(term.getByText('hello')).toBeVisible();
  term.keyUp();
  term.write('X');
  await expectTerminal(term.getByText('Xhello')).toBeVisible();
  expect(highlighted(term)).toEqual([]);
});

test('Down from the bottom row gives focus back to the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyDown();
  await expect.poll(() => highlighted(term)).toEqual([]);
  term.write('typed after down');
  await expectTerminal(term.getByText('typed after down')).toBeVisible();
});

test('Typing while the pane has focus gives focus back to the input box and types there', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.write('typed from the pane');
  await expectTerminal(term.getByText('typed from the pane')).toBeVisible();
  expect(highlighted(term)).toEqual([]);
});

test('Ctrl-D while the pane has focus quits, as it does from an empty input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyCtrlD();
  await expectTerminal(term).toHaveExited();
});

test('Ctrl-C twice while the pane has focus quits, as it does from the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyCtrlC();
  term.keyCtrlC();
  await expectTerminal(term).toHaveExited();
});
