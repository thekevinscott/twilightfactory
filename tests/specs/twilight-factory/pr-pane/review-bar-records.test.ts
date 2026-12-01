import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}\n`).join('');

const repoWithRecord = (commitLine: (sha: string) => string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-review-records-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  writeFileSync(path.join(repo, 'old.txt'), lines(5000));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'reviewed');
  const covered = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(repo, 'new.txt'), lines(600));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'unreviewed');
  mkdirSync(path.join(repo, 'reviews'));
  writeFileSync(path.join(repo, 'reviews/first.md'), `---\n${commitLine(covered)}\n---\n\nLooked fine.\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'review');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
};

test('The review bar reads a record whose commit line carries a YAML comment', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/status-menu',
    cwd: repoWithRecord(sha => `commit: ${sha} # reviewed in the review view`),
    env: { GH_TOKEN: 'gho_pane', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#90\s+🟢/)).toBeVisible();
  await waitForStatus(term, /🟢\s+[▁▂▃#\d]{12} · tests running \(plain\)/);
  await expectTerminal(term.getByText('review ▰▰▱▱ 600/1000')).toBeVisible();
});
