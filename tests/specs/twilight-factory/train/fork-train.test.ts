/**
 * Forking a train: `tf fork <N>` starts a fix train that holds only pull request N, built on main and tested on its
 * own, and takes N off the regular train. It exists so a pull request stuck on a train that keeps failing whole, as
 * #2291 was on #2390, can land by itself (#2447).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { forkTrain } from '../../../../packages/twilight-factory/src/train.ts';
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

// An origin with main, pull/<n>/head refs and a train that has every one of them merged in, and tf's checkout of it.
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fork-train-'));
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
    git(author, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${number}`, head);
  }
  git(author, 'push', '-q', 'origin', 'HEAD:train');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, checkout, heads, train: git(origin, 'rev-parse', 'refs/heads/train') };
};

const listedPull = (number: number, ref: string, sha: string) => ({
  number,
  node_id: `PR_${number}`,
  draft: false,
  head: { ref, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/${repo}/pull/${number}`,
  auto_merge: ref === 'train' ? { merge_method: 'merge' } : null,
  labels: [],
});

// GitHub with the feeders and the regular train's pull request #40, whose run is in progress.
const answering = (heads: { number: number; head: string }[], train: string) =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname } = new URL(url);
    if (url.endsWith('/graphql')) {
      return String(body?.query).includes('Conflicts')
        ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
        : { data: {} };
    }
    if (pathname.endsWith('/pulls') && method === 'POST') {
      return { number: 41, node_id: 'PR_41', html_url: `https://github.com/${repo}/pull/41`, draft: false };
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return [...heads.map(({ number, head }) => listedPull(number, `issue-${number}`, head)), listedPull(40, 'train', train)];
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return {
        total_count: 1,
        workflow_runs: [
          {
            id: 9,
            status: 'in_progress',
            conclusion: null,
            head_sha: train,
            created_at: '2026-12-02T00:00:00Z',
            updated_at: '2026-12-02T00:10:00Z',
            display_title: 'Train tests',
            html_url: `https://github.com/${repo}/actions/runs/9`,
          },
        ],
      };
    }
    return {};
  });

/** Forking one pull request off a regular train in flight (#2447). */
describe('Under merge = train, forking pull request A off a train in flight that carries it', () => {
  /**
   * The fork is a fix train named after A, built on main with A's head and nothing else, so its run tests A alone and
   * its pull request into main lands it like any fix train.
   */
  test('gives a train-fix-A branch with only A, whose pull request into main has auto-merge on', async () => {
    const { origin, checkout, heads, train } = repos([12, 15]);
    const github = answering(heads, train);
    await forkTrain({ cwd: checkout, github: github.github, repo }, 15);
    expect(contains(origin, heads[1]?.head ?? '', 'refs/heads/train-fix-15')).toBe(true);
    expect(contains(origin, heads[0]?.head ?? '', 'refs/heads/train-fix-15')).toBe(false);
    const opened = github.requests.filter(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls'));
    expect(opened.map(({ body }) => [body?.head, body?.base])).toEqual([['train-fix-15', 'main']]);
    const autoMerge = github.requests.filter(({ body }) => String(body?.query).includes('enablePullRequestAutoMerge'));
    expect(autoMerge.map(({ body }) => (body?.variables as { pullRequestId?: string } | undefined)?.pullRequestId)).toEqual(['PR_41']);
  });

  /**
   * A leaves the regular train: it is rebuilt on main without A and keeps its other riders, so a failure of either
   * train no longer holds back the other.
   */
  test('takes A off the regular train and keeps the others on it', async () => {
    const { origin, checkout, heads, train } = repos([12, 15]);
    const github = answering(heads, train);
    await forkTrain({ cwd: checkout, github: github.github, repo }, 15);
    expect(contains(origin, heads[1]?.head ?? '', 'refs/heads/train')).toBe(false);
    expect(contains(origin, heads[0]?.head ?? '', 'refs/heads/train')).toBe(true);
  });
});
