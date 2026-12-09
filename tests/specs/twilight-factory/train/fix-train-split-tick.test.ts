/**
 * Under merge = "train", a fix train of several pull requests whose run failed splits again on the next tick, so a
 * failed batch of three or more keeps narrowing until one pull request is named the culprit (#2049).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildFixTrain } from '../../../../packages/twilight-factory/src/fix-train.ts';
import { trainTick } from '../../../../packages/twilight-factory/src/train.ts';
import { fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const branchHead = (cwd: string, branch: string) => {
  try {
    return git(cwd, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`);
  } catch {
    return '';
  }
};

const commit = (cwd: string, file: string) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// An origin with main and pull/<n>/head refs, and tf's checkout of it under merge = train.
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-split-'));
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
  return { origin, checkout, heads };
};

type Heads = { number: number; head: string }[];

const listedPull = (number: number, ref: string, sha: string) => ({
  number,
  node_id: `PR_${number}`,
  draft: false,
  head: { ref, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/${repo}/pull/${number}`,
  auto_merge: ref.startsWith('train') ? { merge_method: 'merge' } : null,
  labels: [],
});

const failedRun = (sha: string) => ({
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  head_sha: sha,
  created_at: '2026-12-02T00:00:00Z',
  updated_at: '2026-12-02T00:10:00Z',
  display_title: 'Train tests',
  html_url: `https://github.com/${repo}/actions/runs/7`,
});

const graphql = (heads: Heads, body: Request['body']) =>
  String(body?.query).includes('Conflicts')
    ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
    : { data: {} };

// Only the fix train's head has a failed run; the regular train built for #18 has none yet.
const runs = (fixTrain: string, sha: string | null) =>
  sha === null || sha === fixTrain ? { total_count: 1, workflow_runs: [failedRun(fixTrain)] } : { total_count: 0, workflow_runs: [] };

// GitHub with the feeders and the open fix train PR #40 from train-fix-12, whose run on its head failed.
const answering = (heads: Heads, fixTrain: string) => {
  let opened = 40;
  return fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (url.endsWith('/graphql')) {
      return graphql(heads, body);
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return [...heads.map(({ number, head }) => listedPull(number, `issue-${number}`, head)), listedPull(40, 'train-fix-12', fixTrain)];
    }
    if (pathname.endsWith('/pulls')) {
      opened += 1;
      return { number: opened, node_id: `PR_${opened}`, html_url: `https://github.com/${repo}/pull/${opened}`, draft: false };
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return runs(fixTrain, searchParams.get('head_sha'));
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });
};

const merged = (cwd: string, ancestor: string, branch: string) => {
  try {
    git(cwd, 'merge-base', '--is-ancestor', ancestor, `refs/heads/${branch}`);
    return true;
  } catch {
    return false;
  }
};

/**
 * A failed batch of three or more always finds its culprit through a second split. If the tick skipped a failed fix
 * train, its members would wait forever: they are suspects, so they never ride the regular train, and no culprit is
 * named, so no agent starts.
 */
test('Under merge = train, one tick on a failed fix train of two pull requests splits it into one fix train per pull request', async () => {
  const { origin, checkout, heads } = repos([12, 15, 18]);
  const branch = await buildFixTrain(checkout, [12, 15]);
  expect(branch).toBe('train-fix-12');
  const github = answering(heads, branchHead(origin, 'train-fix-12'));
  await trainTick({ cwd: checkout, github: github.github, repo });
  const [twelve, fifteen, eighteen] = heads.map(({ head }) => head);
  expect([merged(origin, twelve, 'train-fix-12'), merged(origin, fifteen, 'train-fix-12'), merged(origin, eighteen, 'train-fix-12')]).toEqual([
    true,
    false,
    false,
  ]);
  expect([merged(origin, twelve, 'train-fix-15'), merged(origin, fifteen, 'train-fix-15'), merged(origin, eighteen, 'train-fix-15')]).toEqual([
    false,
    true,
    false,
  ]);
  const opened = github.requests.filter(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls')).map(({ body }) => body?.head);
  expect(opened).toEqual(expect.arrayContaining(['train-fix-12', 'train-fix-15']));
});
