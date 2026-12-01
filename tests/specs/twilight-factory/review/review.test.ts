import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { openReview, repo } from './review-repos.ts';

const NOTES = Array.from({ length: 100 }, (_, i) => `note ${i}\n`).join('');

test('/review takes over the window and shows the full diff since the last review', async ({ terminal }) => {
  const { dir, reviewed, head } = repo();
  const term = await openReview(terminal, dir);
  await expectTerminal(term.getByText(`Review  ${reviewed.slice(0, 7)}..${head.slice(0, 7)}`)).toBeVisible();
  await expectTerminal(term.getByText('diff --git a/src/add.ts b/src/add.ts')).toBeVisible();
  await expectTerminal(term.getByText('+export const add = (a: number, b: number) =>')).toBeVisible();
  await expectTerminal(term.getByText("+  it('reads a number', () => {")).toBeVisible();
  await expectTerminal(term.getByText('New tests')).notToBeVisible();
  await expectTerminal(term.getByText('c comment')).notToBeVisible();
  await expectTerminal(term.getByText('w save')).notToBeVisible();
  await expectTerminal(term.getByText('claude-opus-5-5')).notToBeVisible();
});

test('j/k and the arrows scroll by a line, g/G jump to the top and bottom', async ({ terminal }) => {
  const { dir } = repo({ 'notes.txt': NOTES });
  const term = await openReview(terminal, dir);
  await expectTerminal(term.getByText('diff --git a/notes.txt b/notes.txt')).toBeVisible();
  term.write('j');
  await expectTerminal(term.getByText('diff --git a/notes.txt b/notes.txt')).notToBeVisible();
  term.write('k');
  await expectTerminal(term.getByText('diff --git a/notes.txt b/notes.txt')).toBeVisible();
  term.keyDown();
  await expectTerminal(term.getByText('diff --git a/notes.txt b/notes.txt')).notToBeVisible();
  term.keyUp();
  await expectTerminal(term.getByText('diff --git a/notes.txt b/notes.txt')).toBeVisible();
  await expectTerminal(term.getByText('+  expect(total).toBe(4);')).notToBeVisible();
  term.write('G');
  await expectTerminal(term.getByText('+  expect(total).toBe(4);')).toBeVisible();
  await expectTerminal(term.getByText('+note 0')).notToBeVisible();
  term.write('g');
  await expectTerminal(term.getByText('+note 0')).toBeVisible();
});

test('Ctrl-d and Ctrl-u scroll by half a page', async ({ terminal }) => {
  const { dir } = repo({ 'notes.txt': NOTES });
  const term = await openReview(terminal, dir);
  await expectTerminal(term.getByText('+note 0')).toBeVisible();
  await expectTerminal(term.getByText('+note 40')).notToBeVisible();
  term.keyCtrlD();
  await expectTerminal(term.getByText('+note 40')).toBeVisible();
  await expectTerminal(term.getByText('+note 0')).notToBeVisible();
  term.write('\x15');
  await expectTerminal(term.getByText('+note 0')).toBeVisible();
});

test('Esc goes back to the chat', async ({ terminal }) => {
  const { dir } = repo();
  const term = await openReview(terminal, dir);
  term.keyEscape();
  await expectTerminal(term.getByText('j/k scroll')).notToBeVisible();
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
});

test('q goes back to the chat', async ({ terminal }) => {
  const { dir } = repo();
  const term = await openReview(terminal, dir);
  term.write('q');
  await expectTerminal(term.getByText('j/k scroll')).notToBeVisible();
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
});

test("Ctrl-C goes back to the chat, as it cancels Pi's own dialogs", async ({ terminal }) => {
  const { dir } = repo();
  const term = await openReview(terminal, dir);
  term.keyCtrlC();
  await expectTerminal(term.getByText('j/k scroll')).notToBeVisible();
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
});

test('With nothing new since the last review it says so', async ({ terminal }) => {
  const { dir, head } = repo();
  writeFileSync(path.join(dir, `reviews/2026-11-02-${head.slice(0, 7)}.md`), `---\ncommit: ${head}\n---\n`);
  const term = await openReview(terminal, dir);
  await expectTerminal(term.getByText(`Nothing to review: main is at ${head.slice(0, 7)}, already reviewed`)).toBeVisible();
});

test('With no review record it says there is nothing to start from', async ({ terminal }) => {
  const { dir } = repo();
  rmSync(path.join(dir, 'reviews'), { recursive: true });
  const term = await openReview(terminal, dir);
  await expectTerminal(term.getByText('No review yet: reviews/ has no record to start from')).toBeVisible();
});
