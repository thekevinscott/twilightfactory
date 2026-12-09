/**
 * A train head gets one test run, the "Train tests" run on its pull request, and tf reads that run (#1978).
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

interface Head {
  number: number;
  head: string;
}

// An origin with main and each pull request's refs, `train` built from them when asked, and tf's checkout of it.
const repos = (numbers: number[], withTrain: boolean) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-one-run-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const heads: Head[] = numbers.map(number => {
    git(author, 'checkout', '-q', '-B', `issue-${number}`, 'origin/main');
    const head = commit(author, `pr-${number}.txt`);
    git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${number}/head`, `HEAD:refs/heads/issue-${number}`);
    return { number, head };
  });
  let train = '';
  if (withTrain) {
    git(author, 'checkout', '-q', '-B', 'train', 'origin/main');
    for (const { number, head } of heads) {
      git(author, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${number}`, head);
    }
    git(author, 'push', '-q', 'origin', 'HEAD:train');
    train = git(author, 'rev-parse', 'HEAD');
  }
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, checkout, heads, train };
};

const TRAIN_PR = 40;

const pull = (number: number, ref: string, sha: string, autoMerge: boolean) => ({
  number,
  node_id: `PR_${number}`,
  draft: false,
  head: { ref, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/${repo}/pull/${number}`,
  auto_merge: autoMerge ? { merge_method: 'merge' } : null,
  labels: [],
});

const run = (sha: string, conclusion: string) => ({
  id: conclusion === 'success' ? 901 : 902,
  status: 'completed',
  conclusion,
  created_at: '2026-12-08T10:00:00Z',
  run_started_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:30:00Z',
  head_sha: sha,
  display_title: 'Tests',
  html_url: `https://github.com/${repo}/actions/runs/900`,
});

const graphql = (heads: Head[], query: string) =>
  query.includes('Conflicts')
    ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
    : { data: {} };

// The dispatched tests.yml run on train passed; the "Train tests" run on its pull request failed.
const runs = (pathname: string, sha: string | null, train: string) => {
  const onTrain = train !== '' && sha === train;
  if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
    return { total_count: 1, workflow_runs: onTrain ? [run(train, 'success')] : [] };
  }
  if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
    return { total_count: 1, workflow_runs: onTrain ? [run(train, 'failure')] : [] };
  }
};

const pulls = (heads: Head[], train: string, method: string) => {
  if (method !== 'GET') {
    return { number: 50, node_id: 'PR_50', html_url: `https://github.com/${repo}/pull/50`, draft: false };
  }
  const feeders = heads.map(({ number, head }) => pull(number, `issue-${number}`, head, false));
  return train === '' ? feeders : [...feeders, pull(TRAIN_PR, 'train', train, true)];
};

const answering = (heads: Head[], train: string) =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return graphql(heads, String(body?.query));
    }
    if (pathname.endsWith('/pulls')) {
      return pulls(heads, train, method);
    }
    if (pathname.endsWith(`/pulls/${TRAIN_PR}`)) {
      return { ...pull(TRAIN_PR, 'train', train, true), body: 'A train.', mergeable_state: 'clean' };
    }
    return runs(pathname, searchParams.get('head_sha'), train) ?? {};
  });

/** tf opens the train's pull request and dispatches no tests.yml run of its own. */
test('Building a train dispatches no tests.yml run: its pull request runs "Train tests"', async () => {
  const { checkout, heads } = repos([12, 15], false);
  const github = answering(heads, '');
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(github.requests.some(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls'))).toBe(true);
  expect(github.requests.filter(({ url }) => new URL(url).pathname.endsWith('/dispatches')).map(({ url }) => new URL(url).pathname)).toEqual([]);
});

/** tf judges a train by its "Train tests" run alone, so a passing tests.yml run on the same head doesn't land it. */
test('A train whose "Train tests" run failed splits, though a tests.yml run on its head passed', async () => {
  const { origin, checkout, heads, train } = repos([12, 15], true);
  const github = answering(heads, train);
  await trainTick({ cwd: checkout, github: github.github, repo });
  const branches = git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/train-fix-*').split('\n').filter(Boolean);
  expect(branches.toSorted()).toEqual(['train-fix-12', 'train-fix-15']);
});
