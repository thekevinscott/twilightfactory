import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const COLS = 120;
const ROW_COUNT = 2;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}\n`).join('');

// A repo whose origin/main has `added` lines after the commit a review record covers.
// The record lands after the code, as a review would; its own lines are not counted.
const repoWith = ({ added, reviewed = true }: { added: number; reviewed?: boolean }) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-review-bar-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  writeFileSync(path.join(repo, 'old.txt'), lines(5000));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'reviewed');
  const covered = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(repo, 'new.txt'), lines(added));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'unreviewed');
  if (reviewed) {
    mkdirSync(path.join(repo, 'reviews'));
    writeFileSync(path.join(repo, 'reviews/first.md'), `---\ncommit: ${covered}\n---\n\nLooked fine.\n`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'review');
  }
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
};

const reversed = (term: Term, text: string | RegExp) => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

const pane = async (terminal, repo: string, env: Record<string, string> = {}) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/status-menu',
    cwd: repo,
    env: { GH_TOKEN: 'gho_pane', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')), ...env },
    cols: COLS,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#90\s+·/)).toBeVisible();
  await waitForStatus(term, /🟢\s+[·•●#\d]{12} · tests running \(plain\)/);
  return term;
};

test('The review bar fills one chunk per 250 unreviewed lines', async ({ terminal }) => {
  const term = await pane(terminal, repoWith({ added: 600 }));
  await expectTerminal(term.getByText('review ▰▰▱▱ 600/1000')).toBeVisible();
});

test('The review bar sits centered in the status row', async ({ terminal }) => {
  const term = await pane(terminal, repoWith({ added: 600 }));
  const bar = 'review ▰▰▱▱ 600/1000';
  await expectTerminal(term.getByText(bar)).toBeVisible();
  const [status] = term.getByText('tests running').cells;
  const [cell] = term.getByText(bar).cells;
  expect(cell?.row).toBe(status?.row);
  expect(Math.abs((cell?.col ?? 0) - Math.floor((COLS - bar.length) / 2))).toBeLessThanOrEqual(1);
});

test('With no review record the review bar is empty', async ({ terminal }) => {
  const term = await pane(terminal, repoWith({ added: 600, reviewed: false }));
  await expectTerminal(term.getByText('review ▱▱▱▱ 0/1000')).toBeVisible();
});

test('At the maximum the review bar is full and says so', async ({ terminal }) => {
  const term = await pane(terminal, repoWith({ added: 1200 }));
  await expectTerminal(term.getByText('review ▰▰▰▰ 1200/1000 full')).toBeVisible();
});

test('TF_REVIEW_CHUNKS and TF_REVIEW_MAX_LOC size the review bar', async ({ terminal }) => {
  const term = await pane(terminal, repoWith({ added: 60 }), { TF_REVIEW_CHUNKS: '2', TF_REVIEW_MAX_LOC: '100' });
  await expectTerminal(term.getByText('review ▰▱ 60/100')).toBeVisible();
});

const toStatusRow = async (term: Term) => {
  await expectTerminal(term.getByText('review ▰▰▱▱')).toBeVisible();
  for (let i = 0; i < ROW_COUNT + 1; i += 1) {
    term.keyUp();
  }
};

test('Right from the status row highlights the review bar, and Left goes back', async ({ terminal }) => {
  const term = await pane(terminal, repoWith({ added: 600 }));
  await toStatusRow(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  term.keyRight();
  await expect.poll(() => reversed(term, 'review ▰▰▱▱')).toBe(true);
  expect(reversed(term, 'tests running')).toBe(false);
  term.keyLeft();
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
});

test('Enter on the review bar opens the review view over the pane', async ({ terminal }) => {
  const term = await pane(terminal, repoWith({ added: 600 }));
  await toStatusRow(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  term.keyRight();
  await expect.poll(() => reversed(term, 'review ▰▰▱▱')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('diff --git a/new.txt b/new.txt')).toBeVisible();
  await expectTerminal(term.getByText('+line 0')).toBeVisible();
  expect(term.getByText(/#90\s+·/).cells).toHaveLength(0);
  expect(term.getByText('tf: the review view is not built yet').cells).toHaveLength(0);
});
