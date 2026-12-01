import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}\n`).join('');

// origin/main has `added` lines past the reviewed commit. The config file stays untracked, so it adds no lines.
const repoWith = (added: number, config?: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-review-chunk-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  writeFileSync(path.join(repo, 'old.txt'), lines(10));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'reviewed');
  const covered = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(repo, 'new.txt'), lines(added));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'unreviewed');
  mkdirSync(path.join(repo, 'reviews'));
  writeFileSync(path.join(repo, 'reviews/first.md'), `---\ncommit: ${covered}\n---\n\nLooked fine.\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'review');
  if (config !== undefined) { writeFileSync(path.join(repo, '.twilightfactory.toml'), config); }
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
};

const reviewBar = async (terminal, repo: string, env: Record<string, string> = {}) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/status-menu',
    cwd: repo,
    env: { GH_TOKEN: 'gho_pane', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')), ...env },
    cols: 120,
    rows: 40,
  });
  await waitForStatus(term, /🟢\s+[·•●#\d]{12} · tests running \(plain\)/);
  return term;
};

test('review_chunk_size in .twilightfactory.toml sets the review bar maximum', async ({ terminal }) => {
  const term = await reviewBar(terminal, repoWith(600, 'review_chunk_size = 2000\n'));
  await expectTerminal(term.getByText('review ▰▱▱▱ 600/2000')).toBeVisible();
});

test('Without review_chunk_size the review bar maximum stays 1000', async ({ terminal }) => {
  const term = await reviewBar(terminal, repoWith(600, ''));
  await expectTerminal(term.getByText('review ▰▰▱▱ 600/1000')).toBeVisible();
});

test('TF_REVIEW_MAX_LOC overrides review_chunk_size', async ({ terminal }) => {
  const term = await reviewBar(terminal, repoWith(60, 'review_chunk_size = 2000\n'), { TF_REVIEW_MAX_LOC: '100' });
  await expectTerminal(term.getByText('review ▰▰▱▱ 60/100')).toBeVisible();
});

test('A review_chunk_size that is not a positive whole number shows an error naming the key', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/status-menu',
    cwd: repoWith(600, 'review_chunk_size = "big"\n'),
    env: { GH_TOKEN: 'gho_pane', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: 160,
    rows: 40,
  });
  await waitForStatus(term, /🔴\s+error: \.twilightfactory\.toml: review_chunk_size/);
});
