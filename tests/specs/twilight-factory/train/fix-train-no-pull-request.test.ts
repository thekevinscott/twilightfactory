/**
 * Under merge = "train", a split that can't open its fix trains' pull requests must not stop every other train (#2389).
 * A failed fix train whose lowest pull request had left it split every tick: the split rebuilt no branch under its
 * pull request, so its failed run stayed, and GitHub refused the new fix trains' pull requests. Each split counted as a
 * started run, so the regular train waited, and nothing landed for hours.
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
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-no-pr-'));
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
  state: 'open',
  merged_at: null,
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

// GitHub with the feeders and fix train PR #40 from train-fix-12 at that branch's head on origin, while it exists.
// Only the head it failed on has a run. GitHub refuses every fix train's pull request with a 422.
const graphql = (heads: Heads, body: Request['body']) =>
  String(body?.query).includes('Conflicts')
    ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
    : { data: {} };

// The open pull requests, or with `head=owner:<branch>` those from that branch.
const listPulls = (origin: string, heads: Heads, branch: string | null) => {
  const fixTrain = branchHead(origin, 'train-fix-12');
  const trains = fixTrain ? [listedPull(40, 'train-fix-12', fixTrain)] : [];
  if (branch !== null) {
    return trains.filter(pull => `owner:${pull.head.ref}` === branch);
  }
  return [...heads.map(({ number, head }) => listedPull(number, `issue-${number}`, head)), ...trains];
};

const openPull = (body: Request['body']) =>
  String(body?.head).startsWith('train-fix-')
    ? Response.json({ message: 'Validation Failed' }, { status: 422 })
    : { number: 50, node_id: 'PR_50', html_url: `https://github.com/${repo}/pull/50`, draft: false };

const answering = (origin: string, heads: Heads, failed: string) =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (url.endsWith('/graphql')) {
      return graphql(heads, body);
    }
    if (pathname.endsWith('/pulls')) {
      return method === 'GET' ? listPulls(origin, heads, searchParams.get('head')) : openPull(body);
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return searchParams.get('head_sha') === failed ? { total_count: 1, workflow_runs: [failedRun(failed)] } : { total_count: 0, workflow_runs: [] };
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

const inTrain = (origin: string, sha: string) => {
  try {
    git(origin, 'merge-base', '--is-ancestor', sha, 'refs/heads/train');
    return true;
  } catch {
    return false;
  }
};

/**
 * #12 pushes after its fix train of #12, #15 and #18 failed, so the split leaves train-fix-12 at its failed head, and
 * GitHub refuses the pull requests of train-fix-15 and train-fix-18. #20, in no fix train, must still ride a regular
 * train within a few ticks, and tf reports that a fix train has no pull request.
 */
test('Under merge = train, a split whose fix trains get no pull request still lets the regular train build on a later tick', async () => {
  const { origin, author, checkout, heads } = repos([12, 15, 18, 20]);
  await buildFixTrain(checkout, [12, 15, 18]);
  const failed = branchHead(origin, 'train-fix-12');
  git(author, 'checkout', '-q', 'issue-12');
  const pushed = commit(author, 'pr-12-again.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  const current = heads.map(pull => (pull.number === 12 ? { number: 12, head: pushed } : pull));
  const github = answering(origin, current, failed);
  const errors: string[] = [];
  const twenty = heads.find(({ number }) => number === 20)?.head ?? '';
  for (let tick = 0; tick < 3 && !(branchHead(origin, 'train') && inTrain(origin, twenty)); tick += 1) {
    await trainTick({
      cwd: checkout,
      github: github.github,
      repo,
      onFixTrainError: error => {
        errors.push(String(error));
      },
    });
  }
  expect(inTrain(origin, twenty)).toBe(true);
  expect(errors).toContain('Error: a fix train has no pull request');
});
