/**
 * A fix train whose members have all left, as when a culprit's agent pushes a fix, is deleted by the train tick (#2051).
 * That deletion is what lets the pushed pull request ride the regular train again: while its old commits sit in an open
 * fix train, it stays a suspect and is kept off every train.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { trainTick } from '../../../../packages/twilight-factory/src/train.ts';
import { fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

const contains = (cwd: string, ancestor: string, ref: string) => {
  try {
    git(cwd, 'merge-base', '--is-ancestor', ancestor, ref);
    return true;
  } catch {
    return false;
  }
};

const hasRef = (cwd: string, ref: string) => git(cwd, 'for-each-ref', '--format=%(refname)', ref) !== '';

// An origin with main, #12 and #15, and train-fix-12 built from main and #12's first head; then #12 gets a new commit.
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-deleted-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-B', 'issue-15', 'origin/main');
  const waiting = commit(author, 'pr-15.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/15/head');
  git(author, 'checkout', '-q', '-B', 'issue-12', 'origin/main');
  const failed = commit(author, 'pr-12.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(author, 'checkout', '-q', '-B', 'train-fix-12', 'origin/main');
  git(author, 'merge', '-q', '--no-ff', '-m', 'Train: pull request #12', failed);
  git(author, 'push', '-q', 'origin', 'HEAD:train-fix-12');
  const fixTrain = git(author, 'rev-parse', 'HEAD');
  git(author, 'checkout', '-q', 'issue-12');
  const fixed = commit(author, 'pr-12-fix.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, checkout, fixed, waiting, fixTrain };
};

const listedPull = (number: number, ref: string, sha: string) => ({
  number,
  node_id: `PR_${number}`,
  draft: false,
  head: { ref, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/${repo}/pull/${number}`,
  auto_merge: null,
  labels: [],
});

// GitHub with #12 at its pushed head, #15, and the fix train's pull request #41.
const answering = (fixed: string, waiting: string, fixTrain: string) => {
  let opened = 41;
  return fakeGitHub(({ method, url, body }: Request) => {
    const { pathname } = new URL(url);
    if (url.endsWith('/graphql')) {
      return String(body?.query).includes('Conflicts')
        ? { data: { repository: { pullRequests: { nodes: [12, 15].map(number => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
        : { data: {} };
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return [listedPull(12, 'issue-12', fixed), listedPull(15, 'issue-15', waiting), listedPull(41, 'train-fix-12', fixTrain)];
    }
    if (pathname.endsWith('/pulls')) {
      opened += 1;
      return { number: opened, node_id: `PR_${opened}`, html_url: `https://github.com/${repo}/pull/${opened}`, draft: false };
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 0, workflow_runs: [] };
    }
    return {};
  });
};

/**
 * One tick deletes the emptied fix train and puts the culprit's pushed head on the regular train. If the deletion broke,
 * the culprit would stay a suspect forever and never land.
 */
test("Under merge = train, a fix train whose culprit pushed a fix is deleted, and the culprit's new head rides the regular train", async () => {
  const { origin, checkout, fixed, waiting, fixTrain } = repos();
  const github = answering(fixed, waiting, fixTrain);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(hasRef(origin, 'refs/heads/train-fix-12')).toBe(false);
  expect(contains(origin, fixed, 'refs/heads/train')).toBe(true);
});
