/**
 * A cancelled "Train tests" run counts as neither passed nor failed, for the train and for fix trains alike (#2232).
 * Counted as failed, it splits innocent riders; counted as passed, a fix train waits for a landing that never comes,
 * since the required check didn't pass.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { buildFixTrain } from '../../../../packages/twilight-factory/src/fix-train.ts';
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

interface Head {
  number: number;
  head: string;
}

// An origin with main and each pull request's pull/<n>/head ref, `train` built from main with all of them, and tf's
// checkout of it under merge = "train".
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-cancelled-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const heads: Head[] = pulls.map(number => {
    git(author, 'checkout', '-q', '-B', `issue-${number}`, 'origin/main');
    const head = commit(author, `pr-${number}.txt`);
    git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${number}/head`, `HEAD:refs/heads/issue-${number}`);
    return { number, head };
  });
  git(author, 'checkout', '-q', '-B', 'train', 'origin/main');
  for (const { number, head } of heads) {
    git(author, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${number}`, head);
  }
  git(author, 'push', '-q', 'origin', 'HEAD:train');
  const train = git(author, 'rev-parse', 'HEAD');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, checkout, heads, train };
};

const pull = (number: number, ref: string, sha: string) => ({
  number,
  node_id: `PR_${number}`,
  draft: false,
  head: { ref, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/${repo}/pull/${number}`,
  auto_merge: { merge_method: 'merge' },
  labels: [],
});

const cancelledRun = (sha: string) => ({
  id: 900,
  status: 'completed',
  conclusion: 'cancelled',
  created_at: '2026-12-08T10:00:00Z',
  run_started_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:05:00Z',
  head_sha: sha,
  display_title: 'Train tests',
  html_url: `https://github.com/${repo}/actions/runs/900`,
});

const graphql = (heads: Head[], query: string) =>
  query.includes('Conflicts')
    ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
    : { data: {} };

// GitHub with the feeders and one train pull request, `train` or a fix train, whose run on its head was cancelled.
const answering = (heads: Head[], trainRef: string, trainHead: string) =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return graphql(heads, String(body?.query));
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 1, workflow_runs: searchParams.get('head_sha') === trainHead ? [cancelledRun(trainHead)] : [] };
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return [...heads.map(({ number, head }) => pull(number, `issue-${number}`, head)), pull(40, trainRef, trainHead)];
    }
    if (/\/pulls\/40$/.test(pathname)) {
      return { ...pull(40, trainRef, trainHead), body: 'A train.', mergeable_state: 'clean' };
    }
    return pathname.includes('/commits/') ? { commit: { committer: { date: '2026-12-08T09:00:00Z' } }, check_runs: [] } : {};
  });

const fixTrains = (origin: string) => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/train-fix-*').split('\n').filter(Boolean);

/** The train's side: a cancelled run is not a failure, so tf neither splits the train nor blames a rider. */
describe('A train whose head run was cancelled', () => {
  /** Two riders would split into two fix trains on a failure. A cancel must not split them. */
  test('Under merge = train, one tick on a cancelled two-rider train makes no fix trains', async () => {
    const { origin, checkout, heads, train } = repos([12, 15]);
    const github = answering(heads, 'train', train);
    await trainTick({ cwd: checkout, github: github.github, repo });
    expect(fixTrains(origin)).toEqual([]);
  });

  /** One rider would be held as the culprit on a failure. A cancel must not hold it or send it to its agent. */
  test('Under merge = train, one tick on a cancelled one-rider train names no culprit', async () => {
    const { origin, checkout, heads, train } = repos([12]);
    const github = answering(heads, 'train', train);
    await trainTick({ cwd: checkout, github: github.github, repo });
    expect(fixTrains(origin)).toEqual([]);
    expect([...(await trainCulprits({ cwd: checkout, github: github.github, repo })).keys()]).toEqual([]);
  });
});

/** The fix train's side: a cancelled run is not a pass, so a fix train on the current main is tested again. */
describe('A fix train whose head run was cancelled', () => {
  /**
   * The required check never passed, so auto-merge never lands it. The tick rebuilds it, which pushes a new head and
   * starts a new run, rather than leaving it to wait.
   */
  test('Under merge = train, one tick rebuilds a cancelled fix train on the current main', async () => {
    const { origin, checkout, heads } = repos([12, 15]);
    process.env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z';
    try {
      await buildFixTrain(checkout, [12, 15]);
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
    const fixTrain = git(origin, 'rev-parse', 'refs/heads/train-fix-12');
    git(origin, 'branch', '-D', 'train');
    const github = answering(heads, 'train-fix-12', fixTrain);
    await trainTick({ cwd: checkout, github: github.github, repo });
    expect(git(origin, 'rev-parse', 'refs/heads/train-fix-12')).not.toBe(fixTrain);
    expect(fixTrains(origin)).toEqual(['train-fix-12']);
  });
});
