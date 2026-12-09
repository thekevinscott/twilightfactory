/**
 * Under merge = "train", a failed train with more than one pull request splits into fix trains, and one with a single
 * pull request sends it back to its agent with the failure (#1856).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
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

// An origin with main, pull/<n>/head refs and a train of those pull requests, and tf's checkout of it under merge = train.
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-split-'));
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

const failedRun = (sha: string) => ({
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  head_sha: sha,
  created_at: '2026-12-02T00:00:00Z',
  updated_at: '2026-12-02T00:10:00Z',
  display_title: 'Tests',
  html_url: `https://github.com/${repo}/actions/runs/7`,
});

type Heads = { number: number; head: string }[];

const graphql = (heads: Heads, body: Request['body']) =>
  String(body?.query).includes('Conflicts')
    ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
    : { data: {} };

const pull = (heads: Heads, train: string, pathname: string) => {
  const one = heads.find(({ number }) => pathname.endsWith(`/pulls/${number}`));
  if (one) {
    return { ...listedPull(one.number, `issue-${one.number}`, one.head, false), body: '' };
  }
  return pathname.endsWith('/pulls/40') ? { ...listedPull(40, 'train', train, true), body: 'A train.' } : undefined;
};

const fixed: [string, unknown][] = [
  [
    '/actions/runs/7/jobs',
    { total_count: 1, jobs: [{ id: 70, name: 'test (1)', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }] },
  ],
  ['/check-runs/70/annotations', [{ message: 'expected 1 to be 2' }]],
  ['/comments', []],
];

// GitHub with the feeders and the open train PR #40, whose run on train's head failed.
const answering = (heads: Heads, train: string) => {
  let opened = 40;
  return fakeGitHub(({ method, url, body }: Request) => {
    const { pathname } = new URL(url);
    if (url.endsWith('/graphql')) {
      return graphql(heads, body);
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return [...heads.map(({ number, head }) => listedPull(number, `issue-${number}`, head, false)), listedPull(40, 'train', train, true)];
    }
    if (pathname.endsWith('/pulls')) {
      opened += 1;
      return { number: opened, node_id: `PR_${opened}`, html_url: `https://github.com/${repo}/pull/${opened}`, draft: false };
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 1, workflow_runs: [failedRun(train)] };
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return pull(heads, train, pathname) ?? fixed.find(([end]) => pathname.endsWith(end))?.[1] ?? {};
  });
};

/**
 * A failed batch must not sit and wait. Splitting it is how tf narrows the failure down to one pull request without
 * anyone stepping in.
 */
test('Under merge = train, one tick on a failed train of two pull requests creates two train-fix branches', async () => {
  const { origin, checkout, heads, train } = repos([12, 15]);
  const github = answering(heads, train);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(branchHead(origin, 'train-fix-12')).not.toBe('');
  expect(branchHead(origin, 'train-fix-15')).not.toBe('');
});

/**
 * A failed run is never retried (#1961), so main moving right after a failed train must not rebuild it with the same
 * pull requests. The next tick splits it into fix trains and leaves `train` at the head that failed (#2273).
 */
test('Under merge = train, a failed train of two pull requests splits even when main moved after it failed', async () => {
  const { origin, author, checkout, heads, train } = repos([12, 15]);
  git(author, 'checkout', '-q', '-B', 'next', 'origin/main');
  commit(author, 'later.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const github = answering(heads, train);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(branchHead(origin, 'train-fix-12')).not.toBe('');
  expect(branchHead(origin, 'train-fix-15')).not.toBe('');
  expect(branchHead(origin, 'train')).toBe(train);
});

/**
 * The culprit's agent gets the failed run's link and its failure messages in its task, so it can fix the right thing
 * without reading GitHub itself.
 */
test("Under merge = train, a failed train of one pull request starts that pull request's agent with the failure", async () => {
  const { checkout, heads, train } = repos([12]);
  const github = answering(heads, train);
  const [{ head }] = heads;
  const pr: OpenPullRequest = {
    number: 12,
    nodeId: 'PR_12',
    draft: false,
    head: 'issue-12',
    base: 'main',
    headSha: head,
    url: `https://github.com/${repo}/pull/12`,
    autoMerge: false,
    labels: [],
  };
  const state = await tickPullRequest(
    { github: github.github, repo, cwd: checkout },
    pr,
    async () => false,
    async () => false,
  );
  expect(state).toBe('AGENT');
  const prompt = await agentPrompt(github.github, repo, 'pr', 12, checkout);
  expect(prompt).toContain(`https://github.com/${repo}/actions/runs/7`);
  expect(prompt).toContain('  - expected 1 to be 2');
});
