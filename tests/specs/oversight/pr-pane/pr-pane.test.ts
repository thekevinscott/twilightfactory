/**
 * The pane at the top of tf's screen: tf's status, then the open issues, with pull requests and closed issues left out
 * (#125).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copiedRepos } from '../../../fixture-copy.ts';
import { expect } from 'vitest';
import { expect as expectTerminal, type Terminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

// The fixture has two open issues, six closed ones and two pull requests.
const pane = async (terminal: TerminalFactory) =>
  (await startTf(terminal, { fixture: 'pr-pane/recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 40 })).term;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// #85 merges after tf starts. Its main tracks no branch, so tf says in chat that it did not pull main.
const repoWithMergedWorktree = () =>
  path.join(
    copiedRepos('pr-pane:merged-worktree', 'tf-pr-pane-', () => {
      const root = mkdtempSync(path.join(tmpdir(), 'tf-pr-pane-template-'));
      const repo = path.join(root, 'repo');
      const upstream = path.join(root, 'upstream.git');
      mkdirSync(repo);
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
      git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
      // tf reads origin to name the repo. git pull goes to a local remote, so it fails the same way every time without the network.
      git(root, 'init', '-q', '--bare', upstream);
      git(repo, 'remote', 'add', 'upstream', upstream);
      git(repo, 'config', 'branch.main.remote', 'upstream');
      git(repo, 'worktree', 'add', '-q', '.worktrees/branch-85', '-b', 'branch-85', 'HEAD');
      git(path.join(repo, '.worktrees/branch-85'), 'commit', '-q', '--allow-empty', '-m', 'branch-85');
      git(repo, 'update-ref', 'refs/remotes/origin/main', 'branch-85');
      return root;
    }),
    'repo',
  );

/** Both open issues in the fixture show with their icon and title. */
test.skip('It shows every open issue in a pane at the top', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+●\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText(/#90\s+●\s+Open since last week/)).toBeVisible();
});

/** Status always holds row 0, so the issues start below it. */
test.skip("It shows tf's status on the pane's first row, above the issues", async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible();
  await expectTerminal(term.getByText(/🟢\s+tests running \(plain\)/)).toBeVisible();
  await expectTerminal(term.getByText(/#90\s+●/)).toBeVisible();
  expect(term.getByText(/🟢\s+tests running \(plain\)/).cells[0]?.row).toBe(0);
  expect(term.getByText(/#90\s+●/).cells[0]?.row).toBe(1);
});

/** Pi's startup text would push the pane and chat down, so tf hides it. */
test.skip("It hides Pi's startup header and resource lists", async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible();
  await expectTerminal(term.getByText('Pi can explain its own features')).notToBeVisible();
  await expectTerminal(term.getByText('[Extensions]')).notToBeVisible();
});

/** The pane is for work still open. */
test.skip('It leaves closed issues out of the pane', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#90\s+●\s+Open since last week/)).toBeVisible();
  await expectTerminal(term.getByText('✅')).notToBeVisible();
  await expectTerminal(term.getByText('Closed on the')).notToBeVisible();
});

const rowOf = (term: Terminal, text: string | RegExp) => term.getByText(text).cells[0]?.row;

/** The newest issue sits at the bottom, next to the input, where Up reaches it first. */
test.skip('It lists the newest open issue last', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#90\s+●/)).toBeVisible();
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible();
  const order = ['#90', '#91'].map(number => rowOf(term, number));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(new Set(order).size).toBe(order.length);
});

/**
 * 18 rows leave the pane 8 after chat's floor: the status row, "+7 more", #108 to #112 and the rule.
 * The oldest fold away, so the newest stay closest to the input.
 */
test.skip('It folds the oldest issues into "+N more" above the rest, keeping the newest by the input', async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/many', env: { GH_TOKEN: 'gho_pane' }, cols: 120, rows: 18 });
  await expectTerminal(term.getByText(/#112\s+●\s+Open issue 112/)).toBeVisible();
  await expectTerminal(term.getByText('+7 more')).toBeVisible();
  await expectTerminal(term.getByText('#111')).toBeVisible();
  expect(rowOf(term, '+7 more')).toBeLessThan(rowOf(term, '#111'));
  expect(rowOf(term, '#111')).toBeLessThan(rowOf(term, '#112'));
  await expectTerminal(term.getByText('Open issue 107')).notToBeVisible();
});

/** The pane lists issues only. A pull request shows through the issue it closes. */
test.skip('It leaves pull requests out of the pane', async ({ terminal }) => {
  const term = await pane(terminal);
  await expectTerminal(term.getByText(/#91\s+●\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText('Open pull request')).notToBeVisible();
  await expectTerminal(term.getByText('Pull request closed on the 23rd')).notToBeVisible();
});

/** #85 merges and tf fails to pull main. That notice in chat must stay visible below the pane, not under it. */
test.skip('It keeps chat below the pane, so a notice is not covered', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/notice',
    cwd: repoWithMergedWorktree(),
    env: { GH_TOKEN: 'gho_pane', TF_POLL_MS: '50' },
    cols: 120,
  });
  await expectTerminal(term.getByText(/#91\s+●\s+Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText('tf: did not pull main: There is no tracking information')).toBeVisible();
});
