/**
 * A train rebuilt with nothing to carry, as when its lone rider is held as the culprit on a quiet repo, holds nothing
 * beyond main. Whether GitHub closes a pull request whose head equals its base is unconfirmed, so tf must not rely on
 * it: an empty train pull request left open would sit with no tests, and the culprit's fix would wait on it (#2065).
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

// An origin with main, pull request #12, and a train carrying only #12; and tf's checkout of it under merge = train.
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-empty-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-B', 'issue-12', 'origin/main');
  const head = commit(author, 'pr-12.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(author, 'checkout', '-q', '-B', 'train', 'origin/main');
  git(author, 'merge', '-q', '--no-ff', '-m', 'Train: pull request #12', head);
  git(author, 'push', '-q', 'origin', 'HEAD:train');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, author, checkout, culprit: { number: 12, head }, failed: git(author, 'rev-parse', 'HEAD') };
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

// GitHub with #12 and the open train PR #40, whose run on the failed head failed. #40 follows origin's train and stays
// open until tf closes it, even once train equals main. No other train head has a run.
const answering = (origin: string, culprit: { number: number; head: string }, failed: string) => {
  let closed = false;
  let opened = 40;
  const trainHead = () => git(origin, 'rev-parse', 'refs/heads/train');
  const runs = (sha: string | null) =>
    sha === failed
      ? {
          total_count: 1,
          workflow_runs: [
            {
              id: 7,
              status: 'completed',
              conclusion: 'failure',
              head_sha: failed,
              created_at: '2026-12-02T00:00:00Z',
              updated_at: '2026-12-02T00:10:00Z',
              display_title: 'Tests',
              html_url: `https://github.com/${repo}/actions/runs/7`,
            },
          ],
        }
      : { total_count: 0, workflow_runs: [] };
  const pulls = (method: string) => {
    if (method !== 'GET') {
      opened += 1;
      return { number: opened, node_id: `PR_${opened}`, html_url: `https://github.com/${repo}/pull/${opened}`, draft: false };
    }
    const feeder = listedPull(culprit.number, 'issue-12', culprit.head, false);
    return closed ? [feeder] : [feeder, listedPull(40, 'train', trainHead(), true)];
  };
  const train = (method: string, body: Request['body']) => {
    if (method === 'PATCH' && body?.state === 'closed') {
      closed = true;
    }
    return { ...listedPull(40, 'train', trainHead(), true), body: 'A train.' };
  };
  return fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (url.endsWith('/graphql')) {
      return String(body?.query).includes('Conflicts')
        ? { data: { repository: { pullRequests: { nodes: [{ number: culprit.number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }] } } } }
        : { data: {} };
    }
    if (pathname.endsWith('/pulls')) {
      return pulls(method);
    }
    if (pathname.endsWith('/pulls/40')) {
      return train(method, body);
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return runs(searchParams.get('head_sha'));
    }
    return {};
  });
};

/**
 * With the culprit held and nothing else waiting, the train is rebuilt empty. Even if GitHub keeps that pull request
 * open, the culprit's fix rides a train the tick after it is pushed, rather than waiting on one nothing tests.
 */
test('Under merge = train, a held culprit whose fix is pushed on a quiet repo rides the next train even if GitHub keeps the empty train pull request open', async () => {
  const { origin, author, checkout, culprit, failed } = repos();
  const github = answering(origin, culprit, failed);
  await trainTick({ cwd: checkout, github: github.github, repo });
  await trainTick({ cwd: checkout, github: github.github, repo });
  git(author, 'checkout', '-q', '-B', 'issue-12', culprit.head);
  culprit.head = commit(author, 'fix-12.txt');
  git(author, 'push', '-q', '--force', 'origin', 'HEAD:refs/pull/12/head');
  await trainTick({ cwd: checkout, github: github.github, repo });
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(contains(origin, culprit.head, 'refs/heads/train')).toBe(true);
});
