import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = ReturnType<typeof startTf>['term'];

// Rows in the order the pane lists them; see the pr-pane/recent fixture.
const ROWS = ['#82', '#83', '#89', '#87', '#85', '#90', '#91'];

const toggle = (term: Term) => term.write('\x1br');

const highlighted = (term: Term) =>
  ROWS.filter(number => {
    const [cell] = term.getByText(number).cells;
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
    return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
  });

const pane = async (terminal) => {
  const { term } = startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 });
  await expectTerminal(term.getByText(/#82\s+closed/)).toBeVisible();
  return term;
};

test('It highlights nothing until the pane has focus', async ({ terminal }) => {
  const term = await pane(terminal);
  expect(highlighted(term)).toEqual([]);
});

test('Alt+R focuses the pane and highlights the newest open issue, on the bottom row', async ({ terminal }) => {
  const term = await pane(terminal);
  toggle(term);
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
});

test('Up and down move the highlight and stop at the ends', async ({ terminal }) => {
  const term = await pane(terminal);
  toggle(term);
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyUp();
  await expect.poll(() => highlighted(term)).toEqual(['#90']);
  term.keyDown();
  term.keyDown();
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  for (let i = 0; i < ROWS.length + 2; i += 1) {
    term.keyUp();
  }
  await expect.poll(() => highlighted(term)).toEqual(['#82']);
});

test('Esc gives focus back to the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  toggle(term);
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  term.keyEscape();
  await expect.poll(() => highlighted(term)).toEqual([]);
  term.write('typed after escape');
  await expectTerminal(term.getByText('typed after escape')).toBeVisible();
});

test('Alt+R again gives focus back to the input box', async ({ terminal }) => {
  const term = await pane(terminal);
  toggle(term);
  await expect.poll(() => highlighted(term)).toEqual(['#91']);
  toggle(term);
  await expect.poll(() => highlighted(term)).toEqual([]);
  term.write('typed after toggle');
  await expectTerminal(term.getByText('typed after toggle')).toBeVisible();
});
