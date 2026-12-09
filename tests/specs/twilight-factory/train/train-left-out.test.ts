/**
 * A failed train whose only pull request doesn't merge onto main settles: the build writes that pull request's head
 * under "Left out" in the train pull request's body, and the next tick reads it back and leaves the train alone
 * (#2053). Without this, a label or pattern drift between writer and reader rebuilds the train on every tick.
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

const commit = (cwd: string, content: string) => {
  writeFileSync(path.join(cwd, 'shared.txt'), `${content}\n`);
  git(cwd, 'add', 'shared.txt');
  git(cwd, 'commit', '-q', '-m', content);
  return git(cwd, 'rev-parse', 'HEAD');
};

const PULL = 12;
const TRAIN_PR = 40;

// An origin whose main and pull request #12 edit the same line, with `train` at main; and tf's checkout of it.
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-left-out-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  const base = commit(author, 'base');
  git(author, 'checkout', '-q', '-b', `issue-${PULL}`);
  const head = commit(author, 'from the pull request');
  git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${PULL}/head`, `HEAD:refs/heads/issue-${PULL}`);
  git(author, 'checkout', '-q', '-B', 'main', base);
  const main = commit(author, 'from main');
  git(author, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:train');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, checkout, head, train: main };
};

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

const failedRun = (sha: string) => ({
  id: 900,
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-08T10:00:00Z',
  run_started_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:30:00Z',
  head_sha: sha,
  display_title: 'Train tests',
  html_url: `https://github.com/${repo}/actions/runs/900`,
});

const graphql = (query: string) =>
  query.includes('Conflicts')
    ? { data: { repository: { pullRequests: { nodes: [{ number: PULL, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }] } } } }
    : { data: {} };

// GitHub after the train's tests failed: #12 not flagged as conflicting, the train PR with auto-merge on and a body
// that keeps whatever tf last wrote to it.
const answering = (head: string, train: string) => {
  let body = 'A train.';
  return fakeGitHub(({ method, url, body: sent }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return graphql(String(sent?.query));
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 1, workflow_runs: searchParams.get('head_sha') === train ? [failedRun(train)] : [] };
    }
    if (pathname.endsWith('/pulls')) {
      return [pull(PULL, `issue-${PULL}`, head, false), pull(TRAIN_PR, 'train', train, true)];
    }
    if (pathname.endsWith(`/pulls/${TRAIN_PR}`)) {
      if (method === 'PATCH') {
        body = String(sent?.body);
      }
      return { ...pull(TRAIN_PR, 'train', train, true), title: 'Train', body, mergeable_state: 'clean' };
    }
    return {};
  });
};

/**
 * The first tick tries #12, can't merge it, and names its head under "Left out". The second tick reads that list
 * back and doesn't rebuild: the body is written once and `train` stays where it is.
 */
test('Under merge = train, a failed train whose only pull request conflicts on merge is rebuilt once, not every tick', async () => {
  const { origin, checkout, head, train } = repos();
  const github = answering(head, train);
  await trainTick({ cwd: checkout, github: github.github, repo });
  await trainTick({ cwd: checkout, github: github.github, repo });
  const writes = github.requests.filter(({ method, url }) => method === 'PATCH' && new URL(url).pathname.endsWith(`/pulls/${TRAIN_PR}`));
  expect(writes).toHaveLength(1);
  const written = String(writes[0]?.body?.body);
  expect(written.slice(written.indexOf("Left out, as they don't merge cleanly:"))).toContain(`#${PULL} at ${head}`);
  expect(git(origin, 'rev-parse', 'train')).toBe(train);
});
