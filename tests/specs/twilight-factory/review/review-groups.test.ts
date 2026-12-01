import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { fakeTuicr, openReview, prRepo, screenRows } from './review-repos.ts';

const PR5 = ' ▸ #5 Parse numbers from input';
const PR5_SUMMARY = '   Lets the calculator read typed numbers and turn junk away. Text that is not a number gets an error.';

const PR_ROWS = [PR5, PR5_SUMMARY, '', ' ▸ No pull request', '', ' ▸ #7 Show the tree spec', '', ' src'];

test('Pull request groups start collapsed: number and title, the whole summary indented under them, a blank line apart', async ({ terminal }) => {
  const { dir } = prRepo();
  const term = await openReview(terminal, dir, fakeTuicr().script, undefined, 'review/prs');
  await expectTerminal(term.getByText('#7 Show the tree spec')).toBeVisible();
  await expectTerminal(term.getByText('6 new tests in 2 PRs')).toBeVisible();
  const rows = screenRows(term);
  const start = rows.indexOf(PR5);
  expect(rows.slice(start, start + PR_ROWS.length)).toEqual(PR_ROWS);
  await expectTerminal(term.getByText('Fixes #2')).notToBeVisible();
  await expectTerminal(term.getByText('reads a number')).notToBeVisible();
});

test('A long summary wraps to two lines under the title and is cut with an ellipsis', async ({ terminal }) => {
  const { dir } = prRepo();
  const term = await openReview(terminal, dir, fakeTuicr().script, undefined, 'review/long-summary');
  await expectTerminal(term.getByText('#7 Show the tree spec')).toBeVisible();
  const rows = screenRows(term);
  const start = rows.indexOf(PR5);
  expect(rows.slice(start, start + 5)).toEqual([
    PR5,
    '   Lets the calculator read typed numbers and turn junk away. Text that is not a number gets an error, and the error quotes the text it',
    '   could not read so the user can fix it. Numbers with commas, spaces or a leading plus sign are read the same way as plain ones. Hex and…',
    '',
    ' ▸ No pull request',
  ]);
  await expectTerminal(term.getByText('binary stay out of scope')).notToBeVisible();
});

test('An expanded pull request group shows the issues it fixes, then its tests by file name', async ({ terminal }) => {
  const { dir } = prRepo();
  const term = await openReview(terminal, dir, fakeTuicr().script, undefined, 'review/prs');
  await expectTerminal(term.getByText('#7 Show the tree spec')).toBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('reads a number')).toBeVisible();
  const rows = screenRows(term);
  const start = rows.indexOf(PR5.replace('▸', '▾'));
  expect(rows.slice(start, start + 8)).toEqual([
    PR5.replace('▸', '▾'),
    PR5_SUMMARY,
    '   Fixes #2, #3',
    '   new.test.ts › Parsing',
    '     ▸ reads a number',
    '     ▸ rejects junk',
    '',
    ' ▸ No pull request',
  ]);
});

test('A pull request whose body has no summary paragraph shows none', async ({ terminal }) => {
  const { dir } = prRepo();
  const term = await openReview(terminal, dir, fakeTuicr().script, undefined, 'review/prs');
  await expectTerminal(term.getByText('#7 Show the tree spec')).toBeVisible();
  term.write('G');
  term.keyEnter();
  await expectTerminal(term.getByText('stands alone')).toBeVisible();
  const rows = screenRows(term);
  expect(rows.slice(rows.indexOf(' ▾ #7 Show the tree spec'), rows.indexOf(' ▾ #7 Show the tree spec') + 2)).toEqual([
    ' ▾ #7 Show the tree spec',
    '   tree.test.ts',
  ]);
  await expectTerminal(term.getByText('Refs #9')).notToBeVisible();
});

test('Enter on a pull request header expands its group, and Enter again collapses it', async ({ terminal }) => {
  const { dir } = prRepo();
  const term = await openReview(terminal, dir, fakeTuicr().script, undefined, 'review/prs');
  await expectTerminal(term.getByText('#7 Show the tree spec')).toBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('reads a number')).toBeVisible();
  await expectTerminal(term.getByText('It adds a new case')).notToBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('reads a number')).notToBeVisible();
  term.write('j');
  term.keyEnter();
  await expectTerminal(term.getByText('It adds a new case')).toBeVisible();
  await expectTerminal(term.getByText('reads a number')).notToBeVisible();
});
