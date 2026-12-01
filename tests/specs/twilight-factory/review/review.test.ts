import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { fakeTuicr, openReview, openTable, repo, screen, screenRows, TREE_SPEC } from './review-repos.ts';

test('/review takes over the window and starts with the new tests in a table', async ({ terminal }) => {
  const { dir, reviewed, head } = repo();
  const term = await openReview(terminal, dir, fakeTuicr().script);
  await expectTerminal(term.getByText(`${reviewed.slice(0, 7)}..${head.slice(0, 7)}`)).toBeVisible();
  await expectTerminal(term.getByText('3 new tests')).toBeVisible();
  await expectTerminal(term.getByText('Enter open/close')).toBeVisible();
  await expectTerminal(term.getByText(' ▸ No pull request')).toBeVisible();
  await expectTerminal(term.getByText('reads a number')).notToBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('Parsing')).toBeVisible();
  await expectTerminal(term.getByText('reads a number')).toBeVisible();
  await expectTerminal(term.getByText('rejects junk')).toBeVisible();
  await expectTerminal(term.getByText('It adds a new case')).toBeVisible();
  // biome-ignore lint/security/noSecrets: an assertion from the fixture spec, not a secret
  await expectTerminal(term.getByText("expect(Number('7')).toBe(7)")).notToBeVisible();
  await expectTerminal(term.getByText('It keeps the old behaviour')).notToBeVisible();
  await expectTerminal(term.getByText('claude-opus-5-5')).notToBeVisible();
});

test('New tests show as a tree: the file, its describes nested under it, and the tests as leaves', async ({ terminal }) => {
  const { dir } = repo({ 'tests/specs/tree.test.ts': TREE_SPEC });
  const term = await openReview(terminal, dir, fakeTuicr().script);
  await expectTerminal(term.getByText('6 new tests')).toBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('reads a number')).toBeVisible();
  const rows = screen(term).split('\n');
  const start = rows.findIndex(row => row.startsWith('   new.test.ts'));
  expect(rows.slice(start, start + 11).map(row => row.trimEnd())).toEqual([
    '   new.test.ts › Parsing',
    '     ▸ reads a number',
    '     ▸ rejects junk',
    '   old.test.ts',
    '     ▸ It adds a new case',
    '   tree.test.ts',
    '     ▸ stands alone',
    '     Outer',
    '       Inner',
    '         ▸ goes deep',
    '       ▸ stays shallow',
  ]);
});

test('Test rows show no line numbers', async ({ terminal }) => {
  const { dir } = repo();
  const term = await openTable(terminal, dir, fakeTuicr().script);
  term.keyEnter();
  await expectTerminal(term.getByText('reads a number')).toBeVisible();
  const rows = screenRows(term);
  expect(rows.find(row => row.includes('reads a number'))).toBe('     ▸ reads a number');
  expect(rows.find(row => row.includes('It adds a new case'))).toBe('     ▸ It adds a new case');
});

test('j and Enter expand the selected test to its source, and Enter collapses it', async ({ terminal }) => {
  const { dir } = repo();
  const term = await openTable(terminal, dir, fakeTuicr().script);
  await expectTerminal(term.getByText('const total = 2 + 2;')).notToBeVisible();
  term.keyEnter();
  term.write('j');
  term.write('j');
  term.write('j');
  term.keyEnter();
  await expectTerminal(term.getByText('const total = 2 + 2;')).toBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('const total = 2 + 2;')).notToBeVisible();
});

test('s opens the src diff in tuicr over the range under review', async ({ terminal }) => {
  const { dir, reviewed, head } = repo();
  const tuicr = fakeTuicr();
  const term = await openTable(terminal, dir, tuicr.script);
  term.write('s');
  await expectTerminal(term.getByText('Name this better')).toBeVisible();
  expect(tuicr.args()).toBe(`-r ${reviewed}..${head} --stdout --no-update-check`);
  await expectTerminal(term.getByText('New tests')).toBeVisible();
});

test('w saves the comments to reviews/ and opens a pull request with them', async ({ terminal }) => {
  const { dir, head, bare } = repo();
  const requests = await proxyRequests();
  const term = await openTable(terminal, dir, fakeTuicr().script, requests.log);
  term.keyEnter();
  term.write('j');
  term.write('c');
  term.write('Check a negative number');
  term.keyEnter();
  await expectTerminal(term.getByText('Check a negative number')).toBeVisible();
  term.write('s');
  await expectTerminal(term.getByText('Name this better')).toBeVisible();
  term.write('w');
  await expectTerminal(term.getByText(/Saved reviews\/\d{4}-\d{2}-\d{2}-\w{7}\.md in #301/)).toBeVisible();

  const branch = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], { cwd: bare, encoding: 'utf8' }).trim();
  expect(branch).toMatch(new RegExp(`^review-\\d{4}-\\d{2}-\\d{2}-${head.slice(0, 7)}$`));
  const file = `reviews/${branch.slice('review-'.length)}.md`;
  const record = execFileSync('git', ['show', `${branch}:${file}`], { cwd: bare, encoding: 'utf8' });
  expect(record).toMatch(new RegExp(`^---\\ncommit: ${head}\\n`));
  expect(record).toContain('`tests/specs/new.test.ts:4` - Check a negative number');
  expect(record).toContain('`src/add.ts:2` - Name this better');
  expect(execFileSync('git', ['rev-parse', `${branch}^`], { cwd: bare, encoding: 'utf8' }).trim()).toBe(head);

  const sent = requestLog(requests.log);
  const created = sent.find(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/pulls'));
  expect(JSON.parse(String(created?.body))).toMatchObject({ head: branch, base: 'main' });
  expect(sent.some(({ url, body }) => url.endsWith('/graphql') && String(body).includes('PR_review'))).toBe(true);
  expect(screen(term)).not.toContain('Save failed');
});

test('Esc goes back to the chat', async ({ terminal }) => {
  const { dir } = repo();
  const term = await openReview(terminal, dir, fakeTuicr().script);
  term.keyEscape();
  await expectTerminal(term.getByText('New tests')).notToBeVisible();
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
});

test("Ctrl-C goes back to the chat, as it cancels Pi's own dialogs", async ({ terminal }) => {
  const { dir } = repo();
  const term = await openReview(terminal, dir, fakeTuicr().script);
  term.keyCtrlC();
  await expectTerminal(term.getByText('New tests')).notToBeVisible();
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
});

test('With nothing new since the last review it says so', async ({ terminal }) => {
  const { dir, head } = repo();
  writeFileSync(path.join(dir, `reviews/2026-11-02-${head.slice(0, 7)}.md`), `---\ncommit: ${head}\n---\n`);
  const term = await openReview(terminal, dir, fakeTuicr().script);
  await expectTerminal(term.getByText(`Nothing to review: main is at ${head.slice(0, 7)}, already reviewed`)).toBeVisible();
});
