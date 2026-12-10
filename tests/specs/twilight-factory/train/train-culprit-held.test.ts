/**
 * A failed train's lone culprit holds back only itself (#1961). The pull requests waiting behind it ride the next train
 * while its agent works on a fix.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { trainCulprits, trainTick } from '../../../../packages/twilight-factory/src/train.ts';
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

// An origin with main, pull/<n>/head refs, and a train of only the riders; and tf's checkout of it under merge = train.
const repos = (pulls: number[], riders: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-culprit-held-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const heads = pulls.map(number => {
    git(author, 'checkout', '-q', '-B', `issue-${number}`, 'origin/main');
    const head = commit(author, `pr-${number}.txt`);
    git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${number}/head`);
    return { number, head };
  });
  git(author, 'checkout', '-q', '-B', 'train', 'origin/main');
  for (const { number, head } of heads) {
    if (riders.includes(number)) {
      git(author, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${number}`, head);
    }
  }
  git(author, 'push', '-q', 'origin', 'HEAD:train');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, author, checkout, heads, train: git(author, 'rev-parse', 'HEAD') };
};

const listedPull = (number: number, ref: string, sha: string, autoMerge: boolean) => ({
  number,
  node_id: `PR_${number}`,
  draft: false,
  head: { ref, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/${repo}/pull/${number}`,
  auto_merge: autoMerge ? { merge_method: 'merge' } : null,
  labels: [],
});

type Heads = { number: number; head: string }[];

const failedRun = (train: string) => ({
  total_count: 1,
  workflow_runs: [
    {
      id: 7,
      status: 'completed',
      conclusion: 'failure',
      head_sha: train,
      created_at: '2026-12-02T00:00:00Z',
      updated_at: '2026-12-02T00:10:00Z',
      display_title: 'Tests',
      html_url: `https://github.com/${repo}/actions/runs/7`,
    },
  ],
});

// GitHub with the feeders and the open train PR #40, whose run on train's head failed. Given origin, PR #40 follows
// origin's train, closes as GitHub closes it once train holds nothing beyond main, and only the failed head has a run.
// Without origin, every train head answers with the failed run.
const answering = (heads: Heads, train: string, origin?: string) => {
  let opened = 40;
  const trainHead = () => (origin ? git(origin, 'rev-parse', 'refs/heads/train') : train);
  const trainOpen = () => !(origin && contains(origin, 'refs/heads/train', 'refs/heads/main'));
  const runs = (sha: string | null) => (origin && sha !== train ? { total_count: 0, workflow_runs: [] } : failedRun(train));
  const listed = () => {
    const feeders = heads.map(({ number, head }) => listedPull(number, `issue-${number}`, head, false));
    return trainOpen() ? [...feeders, listedPull(40, 'train', trainHead(), true)] : feeders;
  };
  return fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (url.endsWith('/graphql')) {
      return String(body?.query).includes('Conflicts')
        ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
        : { data: {} };
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return listed();
    }
    if (pathname.endsWith('/pulls')) {
      opened += 1;
      return { number: opened, node_id: `PR_${opened}`, html_url: `https://github.com/${repo}/pull/${opened}`, draft: false };
    }
    if (pathname.endsWith('/pulls/40')) {
      return { ...listedPull(40, 'train', trainHead(), true), body: 'A train.' };
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return runs(searchParams.get('head_sha'));
    }
    return {};
  });
};

/** The next train is built from the waiting pull requests, and the culprit is left off it. */
test("Under merge = train, a failed one-rider train whose culprit hasn't pushed is rebuilt with the waiting pull requests and without the culprit", async () => {
  const { origin, checkout, heads, train } = repos([12, 15], [12]);
  const github = answering(heads, train);
  await trainTick({ cwd: checkout, github: github.github, repo });
  await trainTick({ cwd: checkout, github: github.github, repo });
  const [culprit, waiting] = heads;
  expect(contains(origin, waiting.head, 'refs/heads/train')).toBe(true);
  expect(contains(origin, culprit.head, 'refs/heads/train')).toBe(false);
});

/**
 * The culprit gets no fix train of its own, so its failed head isn't tested again, and it stays named the culprit until
 * it pushes.
 */
test("Under merge = train, a failed one-rider train's culprit is held off train without a fix train pull request, so its failed head isn't tested again, and stays the culprit", async () => {
  const { checkout, heads, train } = repos([12, 15], [12]);
  const github = answering(heads, train);
  await trainTick({ cwd: checkout, github: github.github, repo });
  await trainTick({ cwd: checkout, github: github.github, repo });
  const opened = github.requests.filter(
    ({ method, url, body }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls') && String(body?.head).startsWith('train-fix-'),
  );
  expect(opened).toEqual([]);
  const culprits = await trainCulprits({ cwd: checkout, github: github.github, repo });
  expect(culprits.get(12)?.id).toBe(7);
});

/**
 * A culprit that failed only on flaky specs gets no commit from its agent, which writes only a comment. Main moving on
 * puts it back on a train, tested with the new main rather than at the head that failed (#1992). The train in flight
 * isn't rebuilt for it when main moves (#2462), so it rides the train after that one lands.
 */
test('Under merge = train, a held culprit whose agent pushed nothing rides a later train once main gains a commit', async () => {
  const { origin, author, checkout, heads, train } = repos([12, 15], [12]);
  const github = answering(heads, train, origin);
  await trainTick({ cwd: checkout, github: github.github, repo });
  await trainTick({ cwd: checkout, github: github.github, repo });
  git(author, 'fetch', '-q', 'origin');
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  commit(author, 'later.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  await trainTick({ cwd: checkout, github: github.github, repo });
  // The train in flight lands, as GitHub lands it once its run passes.
  git(author, 'fetch', '-q', 'origin');
  git(author, 'merge', '-q', '--no-ff', '-m', 'Merge train', 'origin/train');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  await trainTick({ cwd: checkout, github: github.github, repo });
  const [culprit] = heads;
  expect(contains(origin, culprit.head, 'refs/heads/train')).toBe(true);
});

/**
 * The usual way out for a culprit: its agent pushes a fix. That push alone frees it, so the fix rides the next train
 * even on a quiet repo where main never moves (#2052).
 */
test('Under merge = train, a held culprit whose agent pushes a fix is released and rides the next train', async () => {
  // #12 alone: a second pull request would ride the train built without #12, and #12 would wait for that one to land.
  const { origin, author, checkout, heads, train } = repos([12], [12]);
  const github = answering(heads, train, origin);
  await trainTick({ cwd: checkout, github: github.github, repo });
  await trainTick({ cwd: checkout, github: github.github, repo });
  const [culprit] = heads;
  expect(git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/train-fix-12')).toBe('refs/heads/train-fix-12');
  git(author, 'checkout', '-q', '-B', 'issue-12', culprit.head);
  culprit.head = commit(author, 'fix-12.txt');
  git(author, 'push', '-q', '--force', 'origin', 'HEAD:refs/pull/12/head');
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(git(origin, 'for-each-ref', 'refs/heads/train-fix-12')).toBe('');
  const culprits = await trainCulprits({ cwd: checkout, github: github.github, repo });
  expect(culprits.has(12)).toBe(false);
  expect(contains(origin, culprit.head, 'refs/heads/train')).toBe(true);
});
