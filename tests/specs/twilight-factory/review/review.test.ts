import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = ReturnType<typeof startTf>['term'];

const OLD_SPEC = `import { expect, test } from 'vitest';

test('It keeps the old behaviour', () => {
  expect(1).toBe(1);
});
`;

const NEW_CASE = `
test('It adds a new case', () => {
  const total = 2 + 2;
  expect(total).toBe(4);
});
`;

const NEW_SPEC = `import { describe, expect, it } from 'vitest';

describe('Parsing', () => {
  it('reads a number', () => {
    expect(Number('7')).toBe(7);
  });
  it('rejects junk', () => {
    expect(Number.isNaN(Number('x'))).toBe(true);
  });
});
`;

const TREE_SPEC = `import { describe, expect, it, test } from 'vitest';

test('stands alone', () => {
  expect(1).toBe(1);
});

describe('Outer', () => {
  describe('Inner', () => {
    it('goes deep', () => {
      expect(2).toBe(2);
    });
  });
  it('stays shallow', () => {
    expect(3).toBe(3);
  });
});
`;

const EXPORT = `I reviewed your code and have the following comments. Please address them.

1. \`src/add.ts:2\` - Name this better
`;

// Commit `reviewed` holds the old spec; a review record covers it; `head` adds tests and src on top.
// origin pushes to a local bare repo, so saving a review needs no network.
const repo = (extra: Record<string, string> = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-review-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'tf');
  git('config', 'user.email', 'tf@example.com');
  write('tests/specs/old.test.ts', OLD_SPEC);
  git('add', '.');
  git('commit', '-q', '-m', 'old spec');
  const reviewed = git('rev-parse', 'HEAD');
  write(`reviews/2026-11-01-${reviewed.slice(0, 7)}.md`, `---\ncommit: ${reviewed}\n---\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'review');
  write('tests/specs/old.test.ts', OLD_SPEC + NEW_CASE);
  write('tests/specs/new.test.ts', NEW_SPEC);
  for (const [file, text] of Object.entries(extra)) { write(file, text); }
  write('src/add.ts', 'export const add = (a: number, b: number) =>\n  a + b;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'new tests');
  const head = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: bare });
  git('config', 'remote.origin.pushurl', bare);
  return { dir, reviewed, head, bare };
};

// The same tests as repo(), landed on main as PR #5 (a merge), a direct commit, then PR #7 (a squash).
const prRepo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-review-prs-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (subject: string, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    git('add', '.');
    git('commit', '-q', '-m', subject);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'tf');
  git('config', 'user.email', 'tf@example.com');
  const reviewed = commit('old spec', { 'tests/specs/old.test.ts': OLD_SPEC });
  commit('review', { [`reviews/2026-11-01-${reviewed.slice(0, 7)}.md`]: `---\ncommit: ${reviewed}\n---\n` });
  git('checkout', '-q', '-b', 'parsing');
  commit('Parse numbers', { 'tests/specs/new.test.ts': NEW_SPEC });
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', 'parsing', '-m', 'Merge pull request #5 from thekevinscott/parsing');
  commit('Add a case to the old spec', { 'tests/specs/old.test.ts': OLD_SPEC + NEW_CASE });
  commit('Show the tree spec (#7)', { 'tests/specs/tree.test.ts': TREE_SPEC });
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { dir };
};

// Stands in for tuicr: records its arguments and prints an export on stdout, as `tuicr --stdout` does.
const fakeTuicr = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-tuicr-'));
  const script = path.join(dir, 'tuicr');
  writeFileSync(script, `#!/bin/sh\necho "$@" > "${dir}/args"\ncat <<'EOF'\n${EXPORT}EOF\n`);
  chmodSync(script, 0o755);
  return { script, args: () => readFileSync(path.join(dir, 'args'), 'utf8').trim() };
};

// Commands typed during startup are held in the editor, so Enter is pressed until the review opens.
const openReview = async (terminal, cwd: string, tuicr: string, log?: string, fixture = 'review/save') => {
  const { term } = startTf(terminal, {
    fixture,
    log,
    cwd,
    cols: 140,
    rows: 40,
    env: { GH_TOKEN: 'gho_review', TF_TUICR: tuicr },
  });
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
  term.write('/review');
  await vi.waitFor(() => {
    term.keyEnter();
    if (term.getByText('New tests').cells.length === 0) { throw new Error('the review has not opened'); }
  });
  return term;
};

// Keys pressed while the range loads do nothing, so wait for the table.
const openTable = async (terminal, cwd: string, tuicr: string, log?: string) => {
  const term = await openReview(terminal, cwd, tuicr, log);
  await expectTerminal(term.getByText('3 new tests')).toBeVisible();
  return term;
};

const screen = (term: Term) => term.getBuffer().map(row => row.join('')).join('\n');

test('/review takes over the window and starts with the new tests in a table', async ({ terminal }) => {
  const { dir, reviewed, head } = repo();
  const term = await openReview(terminal, dir, fakeTuicr().script);
  await expectTerminal(term.getByText(`${reviewed.slice(0, 7)}..${head.slice(0, 7)}`)).toBeVisible();
  await expectTerminal(term.getByText('3 new tests')).toBeVisible();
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
  const rows = screen(term).split('\n');
  const start = rows.findIndex(row => row.startsWith('   tests/specs/new.test.ts'));
  expect(rows.slice(start, start + 12).map(row => row.match(/^ *(?:▸ )?\S+(?: \S+)*/)?.[0])).toEqual([
    '   tests/specs/new.test.ts',
    '     Parsing',
    '       ▸ reads a number',
    '       ▸ rejects junk',
    '   tests/specs/old.test.ts',
    '     ▸ It adds a new case',
    '   tests/specs/tree.test.ts',
    '     ▸ stands alone',
    '     Outer',
    '       Inner',
    '         ▸ goes deep',
    '       ▸ stays shallow',
  ]);
});

const rowsOf = (term: Term) =>
  screen(term)
    .split('\n')
    .map(row => row.match(/^ *(?:[▸▾] )?\S+(?: \S+)*/)?.[0])
    .filter(Boolean);

const PR_ROWS = [
  ' ▾ #5 Parse numbers from input · Fixes #2, #3 · 2 tests',
  '   Lets the calculator read typed numbers and turn junk away.',
  '   tests/specs/new.test.ts',
  '     Parsing',
  '       ▸ reads a number',
  '       ▸ rejects junk',
  ' ▾ No pull request · 1 test',
  '   tests/specs/old.test.ts',
  '     ▸ It adds a new case',
  ' ▾ #7 Show the tree spec · 3 tests',
  '   tests/specs/tree.test.ts',
  '     ▸ stands alone',
  '     Outer',
  '       Inner',
  '         ▸ goes deep',
  '       ▸ stays shallow',
];

test('New tests group by the pull request that added them, in merge order, with its title, issues, summary and count', async ({ terminal }) => {
  const { dir } = prRepo();
  const term = await openReview(terminal, dir, fakeTuicr().script, undefined, 'review/prs');
  await expectTerminal(term.getByText('#7 Show the tree spec')).toBeVisible();
  await expectTerminal(term.getByText('6 new tests')).toBeVisible();
  const rows = rowsOf(term);
  const start = rows.indexOf(PR_ROWS[0]);
  expect(rows.slice(start, start + PR_ROWS.length)).toEqual(PR_ROWS);
});

test('A pull request whose body has no summary paragraph shows none', async ({ terminal }) => {
  const { dir } = prRepo();
  const term = await openReview(terminal, dir, fakeTuicr().script, undefined, 'review/prs');
  await expectTerminal(term.getByText('#7 Show the tree spec')).toBeVisible();
  const rows = rowsOf(term);
  expect(rows[rows.indexOf(' ▾ #7 Show the tree spec · 3 tests') + 1]).toBe('   tests/specs/tree.test.ts');
  await expectTerminal(term.getByText('Refs #9')).notToBeVisible();
});

test('Enter on a pull request header collapses its group, and Enter again expands it', async ({ terminal }) => {
  const { dir } = prRepo();
  const term = await openReview(terminal, dir, fakeTuicr().script, undefined, 'review/prs');
  await expectTerminal(term.getByText('#7 Show the tree spec')).toBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('reads a number')).notToBeVisible();
  const rows = rowsOf(term);
  const start = rows.indexOf(' ▸ #5 Parse numbers from input · Fixes #2, #3 · 2 tests');
  expect(rows.slice(start, start + 2)).toEqual([' ▸ #5 Parse numbers from input · Fixes #2, #3 · 2 tests', ' ▾ No pull request · 1 test']);
  term.write('j');
  term.keyEnter();
  await expectTerminal(term.getByText('It adds a new case')).notToBeVisible();
  term.write('k');
  term.keyEnter();
  await expectTerminal(term.getByText('reads a number')).toBeVisible();
  await expectTerminal(term.getByText('It adds a new case')).notToBeVisible();
});

test('j and Enter expand the selected test to its source, and Enter collapses it', async ({ terminal }) => {
  const { dir } = repo();
  const term = await openTable(terminal, dir, fakeTuicr().script);
  await expectTerminal(term.getByText('const total = 2 + 2;')).notToBeVisible();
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
