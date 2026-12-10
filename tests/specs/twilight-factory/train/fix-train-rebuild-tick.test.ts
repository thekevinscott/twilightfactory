/**
 * A fix train that conflicts with main is rebuilt on main by the train tick itself (#2050). One merely behind main is
 * left as it is: main doesn't require branches up to date, so it lands once its tests pass (#2462).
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
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-rebuild-'));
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

const passedRun = (sha: string) => ({
  id: 9,
  status: 'completed',
  conclusion: 'success',
  head_sha: sha,
  created_at: '2026-12-02T00:00:00Z',
  updated_at: '2026-12-02T00:10:00Z',
  display_title: 'Train tests',
  html_url: `https://github.com/${repo}/actions/runs/9`,
});

type Heads = { number: number; head: string }[];

const mergeable = (number: number, conflicting = false) =>
  conflicting ? { number, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } : { number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' };

const mergeStates = (heads: Heads, conflicting: boolean) => ({
  data: { repository: { pullRequests: { nodes: [...heads.map(({ number }) => mergeable(number)), mergeable(41, conflicting)] } } },
});

// GitHub with the feeders and the open fix-train PR #41, whose run on its head passed, and whether GitHub says #41
// conflicts with main.
const answering = (heads: Heads, fixTrain: string, conflicting = false) =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname } = new URL(url);
    if (url.endsWith('/graphql')) {
      return String(body?.query).includes('Conflicts') ? mergeStates(heads, conflicting) : { data: {} };
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return [...heads.map(({ number, head }) => listedPull(number, `issue-${number}`, head)), listedPull(41, 'train-fix-12', fixTrain)];
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 1, workflow_runs: [passedRun(fixTrain)] };
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

// Built with a past commit date, so a rebuild in the tick always moves the branch to a new commit.
const builtFixTrain = async (origin: string, checkout: string) => {
  process.env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z';
  try {
    await buildFixTrain(checkout, [12, 15]);
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
  return git(origin, 'rev-parse', 'refs/heads/train-fix-12');
};

/**
 * A train landing while a fix train is open leaves that fix train behind main. Rebuilding it there would test it again
 * for nothing: its passed run stands and it lands as it is (#2462).
 */
test('Under merge = train, one tick leaves a green fix train behind main as it is', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = await builtFixTrain(origin, checkout);
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  commit(author, 'later.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const github = answering(heads, fixTrain);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(git(origin, 'rev-parse', 'refs/heads/train-fix-12')).toBe(fixTrain);
});

/**
 * A fix train that conflicts with main can't land, so one tick rebuilds it on the new main with the same pull requests,
 * or it sits blocked and its members stay off every regular train (#2462).
 */
test('Under merge = train, one tick rebuilds a fix train that conflicts with main on the new main with the same pull requests', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = await builtFixTrain(origin, checkout);
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  const main = commit(author, 'later.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const github = answering(heads, fixTrain, true);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(contains(origin, main, 'refs/heads/train-fix-12')).toBe(true);
  for (const { head } of heads) {
    expect(contains(origin, head, 'refs/heads/train-fix-12')).toBe(true);
  }
});

/**
 * The other side of the same check: a green fix train already on main's head is left as it is. Rebuilding it would
 * throw away its passed run and test it again for nothing.
 */
test('Under merge = train, one tick leaves a green fix train on the current main as it is', async () => {
  const { origin, checkout, heads } = repos([12, 15]);
  const fixTrain = await builtFixTrain(origin, checkout);
  const github = answering(heads, fixTrain);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(git(origin, 'rev-parse', 'refs/heads/train-fix-12')).toBe(fixTrain);
});

/**
 * A fix train keeps its branch and pull request when its lowest-numbered member leaves, as a closed pull request does
 * (#2230). Renamed after the next member, the rebuild pushed a branch with no pull request and no run, and that member
 * sat on no train at all. It conflicts with main, since one merely behind main isn't rebuilt (#2462).
 */
test('Under merge = train, a fix train rebuilt after its lowest member leaves keeps its branch and holds the rest', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = await builtFixTrain(origin, checkout);
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  const main = commit(author, 'later.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const remaining = heads.filter(({ number }) => number !== 12);
  const github = answering(remaining, fixTrain, true);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(contains(origin, main, 'refs/heads/train-fix-12')).toBe(true);
  expect(contains(origin, remaining[0]?.head ?? '', 'refs/heads/train-fix-12')).toBe(true);
  expect(git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/train-fix-15')).toBe('');
});
