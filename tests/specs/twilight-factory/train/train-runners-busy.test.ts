/**
 * tf starts no more train runs than the repository's runners can take (#2330). Ten "Train tests" runs once waited on
 * GitHub at once, so only two moved and nothing landed for an hour. A train run still waiting for a runner shows the
 * runners are full, whatever their limit in that repository, so tf starts no other until it gets one.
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

const commit = (cwd: string, file: string) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// An origin with main and pull/<n>/head refs, and tf's checkout of it under merge = train.
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-runners-'));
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

const run = (sha: string, status: string) => ({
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
interface OpenTrain {
  number: number;
  branch: string;
  sha: string;
  status: string;
}

const runsOn = (trains: OpenTrain[], sha: string | null) => {
  const train = trains.find(each => each.sha === sha);
  return { total_count: train ? 1 : 0, workflow_runs: train ? [run(train.sha, train.status)] : [] };
};

// GitHub with the feeders and the open fix trains, each with its run's status on its head. Every fix train conflicts
// with main, so each would be rebuilt (#2462).
const answering = (heads: Heads, trains: OpenTrain[]) =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (url.endsWith('/graphql')) {
      return String(body?.query).includes('Conflicts')
        ? {
            data: {
              repository: {
                pullRequests: {
                  nodes: [
                    ...heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })),
                    ...trains.map(({ number }) => ({ number, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })),
                  ],
                },
              },
            },
          }
        : { data: {} };
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return [...heads.map(({ number, head }) => listedPull(number, `issue-${number}`, head)), ...trains.map(t => listedPull(t.number, t.branch, t.sha))];
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return runsOn(trains, searchParams.get('head_sha'));
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

// Built with a past commit date, so a rebuild in the tick always moves the branch to a new commit.
const builtFixTrain = async (origin: string, checkout: string, pulls: number[]) => {
  process.env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z';
  try {
    const branch = await buildFixTrain(checkout, pulls);
    return git(origin, 'rev-parse', `refs/heads/${branch}`);
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
};

const landOnMain = (author: string) => {
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  commit(author, 'later.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
};

/**
 * A fix train that conflicts with main would be rebuilt, which starts its run again. While another train's run still waits for a
 * runner, that run would only queue behind it, so the tick leaves the fix train as it is.
 */
test('Under merge = train, a tick starts no train run while another train run waits for a runner', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const behind = await builtFixTrain(origin, checkout, [12]);
  const queued = await builtFixTrain(origin, checkout, [15]);
  landOnMain(author);
  const github = answering(heads, [
    { number: 41, branch: 'train-fix-12', sha: behind, status: 'completed' },
    { number: 42, branch: 'train-fix-15', sha: queued, status: 'queued' },
  ]);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(git(origin, 'rev-parse', 'refs/heads/train-fix-12')).toBe(behind);
});

/**
 * A train landing can leave several fix trains conflicting with main at once. Rebuilding them all in one tick would
 * start every run together and flood the runners, so a tick starts one and the next tick sees whether it got a runner.
 */
test('Under merge = train, one tick rebuilds only one of two fix trains that conflict with main', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const first = await builtFixTrain(origin, checkout, [12]);
  const second = await builtFixTrain(origin, checkout, [15]);
  landOnMain(author);
  const github = answering(heads, [
    { number: 41, branch: 'train-fix-12', sha: first, status: 'completed' },
    { number: 42, branch: 'train-fix-15', sha: second, status: 'completed' },
  ]);
  await trainTick({ cwd: checkout, github: github.github, repo });
  const moved = [git(origin, 'rev-parse', 'refs/heads/train-fix-12') !== first, git(origin, 'rev-parse', 'refs/heads/train-fix-15') !== second];
  expect(moved.filter(Boolean)).toHaveLength(1);
});
