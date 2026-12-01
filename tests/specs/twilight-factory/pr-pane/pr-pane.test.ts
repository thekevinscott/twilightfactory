import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// The fixture has two open issues, six closed ones and two pull requests.
const pane = async (terminal) => (await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 })).term;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// #85 closes after tf starts, and its worktree's commit is already on origin/main, so tf removes it and says so.
const repoWithMergedWorktree = () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-pr-pane-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'worktree', 'add', '-q', '.worktrees/branch-85', '-b', 'branch-85', 'HEAD');
  git(path.join(repo, '.worktrees/branch-85'), 'commit', '-q', '--allow-empty', '-m', 'branch-85');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'branch-85');
  return repo;
};

test('It shows every open issue in a pane at the top', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+🟢\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText(/#90\s+🟢\s+Open since last week/)).toBeVisible();
});

test("It shows tf's status on the pane's first row, above the issues", async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+🟢/)).toBeVisible();
  await expectTerminal(term.getByText(/🟢\s+[▁▂▃#\d]{12} · tests running \(plain\)/)).toBeVisible();
  expect(term.getByText(/🟢\s+[▁▂▃#\d]{12} · tests running \(plain\)/).cells[0]?.row).toBe(0);
  expect(term.getByText(/#90\s+🟢/).cells[0]?.row).toBe(1);
});

test("It hides Pi's startup header and resource lists", async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+🟢/)).toBeVisible();
  await expectTerminal(term.getByText('Pi can explain its own features')).notToBeVisible();
  await expectTerminal(term.getByText('[Extensions]')).notToBeVisible();
});

test('It leaves closed issues out of the pane', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#90\s+🟢\s+Open since last week/)).toBeVisible();
  await expectTerminal(term.getByText('🟣')).notToBeVisible();
  await expectTerminal(term.getByText('Closed on the')).notToBeVisible();
});

const rowOf = (term, text: string | RegExp) => term.getByText(text).cells[0]?.row;

test('It lists the newest open issue last', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#90\s+🟢/)).toBeVisible();
  const order = ['#90', '#91'].map(number => rowOf(term, number));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(new Set(order).size).toBe(order.length);
});

test('It folds the oldest issues into "+N more" above the rest, keeping the newest by the input', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/many', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await expectTerminal(term.getByText(/#112\s+🟢\s+Open issue 112/)).toBeVisible();
  await expectTerminal(term.getByText('+10 more')).toBeVisible();
  expect(rowOf(term, '+10 more')).toBeLessThan(rowOf(term, '#111'));
  expect(rowOf(term, '#111')).toBeLessThan(rowOf(term, '#112'));
  await expectTerminal(term.getByText('Open issue 110')).notToBeVisible();
});

test('It leaves pull requests out of the pane', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+🟢\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText('Open pull request')).notToBeVisible();
  await expectTerminal(term.getByText('Pull request closed on the 23rd')).notToBeVisible();
});

test('It keeps chat below the pane, so a notice is not covered', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/notice',
    cwd: repoWithMergedWorktree(),
    env: { GH_TOKEN: 'gho_pane', TF_POLL_MS: '50' },
    cols: 120,
  });
  await expectTerminal(term.getByText(/#91\s+🟢\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText('tf: #85 merged: removed .worktrees/branch-85')).toBeVisible();
});

// The tall fixture has 40 open issues, #140 down to #101. Below the pane: 20 rows of chat, Pi's input box (3) and Pi's footer (2).
const tallPane = async (terminal, rows: number) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/tall', env: { GH_TOKEN: 'gho_pane' }, cols: 100, rows });
  await expectTerminal(term.getByText(/#140\s+🟢/)).toBeVisible();
  // The issue rows can draw while the status row still reads `checking`; the state read lands later under load.
  await waitForStatus(term, /🟢\s+[▁▂▃#\d]{12} · tests running \(plain\)/);
  return term;
};
const line = (term, row: number) => term.getViewableBuffer()[row].join('');

test('It gives the pane the rows left after 20 rows of chat, folding the rest into +N more', async ({ terminal }) => {
  const term = await tallPane(terminal, 40);
  await expectTerminal(term.getByText('+28 more')).toBeVisible();
  expect(line(term, 0)).toMatch(/🟢\s+[▁▂▃#\d]{12} · tests running \(plain\)/);
  expect(line(term, 1)).toMatch(/\+28 more/);
  expect(line(term, 2)).toMatch(/#129\s+🟢/);
  expect(line(term, 13)).toMatch(/#140\s+🟢/);
  expect(line(term, 14)).toMatch(/^─+$/);
});

test('It shrinks the pane to a few rows on a short terminal', async ({ terminal }) => {
  const term = await tallPane(terminal, 24);
  await expectTerminal(term.getByText('+39 more')).toBeVisible();
  expect(line(term, 0)).toMatch(/🟢\s+[▁▂▃#\d]{12} · tests running \(plain\)/);
  expect(line(term, 1)).toMatch(/\+39 more/);
  expect(line(term, 2)).toMatch(/#140\s+🟢/);
  expect(line(term, 3)).toMatch(/^─+$/);
});
