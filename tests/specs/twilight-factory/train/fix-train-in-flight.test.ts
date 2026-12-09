/**
 * When a failed train splits into several fix trains, each one that lands moves main and leaves the others behind it.
 * A fix train whose run is still in progress keeps that run: tf does not rebuild it until the run ends, so splitting n
 * pull requests costs about n runs rather than n squared (#2320). It still lands only on a green run of what it lands:
 * once its run ends behind main, it is rebuilt on the new main and tested again.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { buildFixTrain } from '../../../../packages/twilight-factory/src/fix-train.ts';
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

// An origin with main and pull/<n>/head refs, and tf's checkout of it under merge = train.
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-in-flight-'));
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
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, author, checkout, heads };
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

const run = (sha: string, status: 'in_progress' | 'completed') => ({
  id: 9,
  status,
  conclusion: status === 'completed' ? 'success' : null,
  head_sha: sha,
  created_at: '2026-12-02T00:00:00Z',
  updated_at: '2026-12-02T00:10:00Z',
  display_title: 'Train tests',
  html_url: `https://github.com/${repo}/actions/runs/9`,
});

type Heads = { number: number; head: string }[];

// GitHub with the feeders and the open fix-train PR #41, with one "Train tests" run on its head.
const answering = (heads: Heads, fixTrain: string, status: 'in_progress' | 'completed') =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname } = new URL(url);
    if (url.endsWith('/graphql')) {
      return String(body?.query).includes('Conflicts')
        ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
        : { data: {} };
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return [...heads.map(({ number, head }) => listedPull(number, `issue-${number}`, head)), listedPull(41, 'train-fix-12', fixTrain)];
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 1, workflow_runs: [run(fixTrain, status)] };
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

// A fix train of #12 and #15, then main moves under it, as when another fix train lands.
const leftBehind = async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  process.env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z';
  try {
    await buildFixTrain(checkout, [12, 15]);
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
  const fixTrain = git(origin, 'rev-parse', 'refs/heads/train-fix-12');
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  const main = commit(author, 'landed.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  return { origin, checkout, heads, fixTrain, main };
};

/** A fix train left behind main by another one landing, while its own run is in progress and after it ends (#2320). */
describe('Under merge = train, a fix train left behind main by another landing', () => {
  /**
   * Rebuilding it would force-push its branch and cancel its run, so every landing threw away the runs of every other
   * fix train still testing. Its branch stays where it is until the run ends.
   */
  test('keeps its run in progress: one tick leaves its branch as it is', async () => {
    const { origin, checkout, heads, fixTrain } = await leftBehind();
    const github = answering(heads, fixTrain, 'in_progress');
    await trainTick({ cwd: checkout, github: github.github, repo });
    expect(git(origin, 'rev-parse', 'refs/heads/train-fix-12')).toBe(fixTrain);
  });

  /**
   * A run that passed on the old main says nothing about the new one, and main requires its check up to date, so once
   * the run ends the fix train is rebuilt on the new main to be tested again before it lands.
   */
  test('is rebuilt on the new main once its run has ended', async () => {
    const { origin, checkout, heads, fixTrain, main } = await leftBehind();
    const github = answering(heads, fixTrain, 'completed');
    await trainTick({ cwd: checkout, github: github.github, repo });
    expect(contains(origin, main, 'refs/heads/train-fix-12')).toBe(true);
    for (const { head } of heads) {
      expect(contains(origin, head, 'refs/heads/train-fix-12')).toBe(true);
    }
  });
});
