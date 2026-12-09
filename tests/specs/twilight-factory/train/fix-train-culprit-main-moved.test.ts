/**
 * A fix train of one pull request whose run failed names that pull request the culprit, even when main moves before
 * tf's next tick (#2231). Before, the fix train behind main was rebuilt and tested again, so the culprit got no agent
 * and its failed run was retried, against #1961.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { buildFixTrain } from '../../../../packages/twilight-factory/src/fix-train.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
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

const contains = (cwd: string, ancestor: string, ref: string) => {
  try {
    git(cwd, 'merge-base', '--is-ancestor', ancestor, ref);
    return true;
  } catch {
    return false;
  }
};

const FIX_PR = 41;

// An origin with #12's branch and `train-fix-12` built from main with it, then main moved on by one commit; and tf's
// checkout of it under merge = train.
const repos = async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-culprit-moved-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-B', 'issue-12', 'origin/main');
  const head = commit(author, 'pr-12.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head', 'HEAD:refs/heads/issue-12');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  await buildFixTrain(checkout, [12]);
  const failed = git(origin, 'rev-parse', 'refs/heads/train-fix-12');
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  const main = commit(author, 'later.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(checkout, 'fetch', '-q', 'origin');
  return { origin, checkout, head, failed, main };
};

const pull = (number: number, ref: string, sha: string) => ({
  number,
  node_id: `PR_${number}`,
  draft: false,
  head: { ref, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/${repo}/pull/${number}`,
  auto_merge: number === FIX_PR ? { merge_method: 'merge' } : null,
  labels: [],
});

const failedRun = (sha: string) => ({
  id: 900,
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-09T16:40:00Z',
  run_started_at: '2026-12-09T16:40:00Z',
  updated_at: '2026-12-09T17:00:40Z',
  head_sha: sha,
  display_title: 'Train tests',
  html_url: `https://github.com/${repo}/actions/runs/900`,
});

interface IssueComment {
  issue: number;
  body: string;
  createdAt: string;
}

const comments = (pathname: string, all: IssueComment[]) => {
  const issue = Number(/\/issues\/(?<n>\d+)\/comments$/.exec(pathname)?.groups?.n);
  return all
    .filter(comment => comment.issue === issue)
    .map(({ body, createdAt }, index) => ({ id: 700 + index, body, created_at: createdAt, user: { type: 'User' } }));
};

const onePull = (number: number, head: string, failed: string) => {
  if (number === 12) {
    return { ...pull(12, 'issue-12', head), body: '', mergeable_state: 'clean' };
  }
  return number === FIX_PR ? { ...pull(FIX_PR, 'train-fix-12', failed), body: 'A fix train.', mergeable_state: 'clean' } : undefined;
};

const graphql = (query: string) =>
  query.includes('Conflicts')
    ? { data: { repository: { pullRequests: { nodes: [{ number: 12, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }] } } } }
    : { data: {} };

const pullList = (method: string, head: string, failed: string) =>
  method === 'GET'
    ? [pull(12, 'issue-12', head), pull(FIX_PR, 'train-fix-12', failed)]
    : { number: 50, node_id: 'PR_50', html_url: `https://github.com/${repo}/pull/50`, draft: false };

const rest = (pathname: string, all: IssueComment[]) => {
  if (pathname.endsWith('/reviews')) {
    return [];
  }
  if (pathname.endsWith('/comments')) {
    return comments(pathname, all);
  }
  return pathname.includes('/commits/') ? { commit: { committer: { date: '2026-12-09T09:00:00Z' } }, check_runs: [] } : {};
};

// GitHub after `train-fix-12`'s one run failed: #12, and the fix train's pull request #41 on the failed head.
const answering = (head: string, failed: string, all: IssueComment[] = []) =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return graphql(String(body?.query));
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 1, workflow_runs: searchParams.get('head_sha') === failed ? [failedRun(failed)] : [] };
    }
    if (pathname.endsWith('/pulls')) {
      return pullList(method, head, failed);
    }
    return onePull(Number(/\/pulls\/(?<n>\d+)$/.exec(pathname)?.groups?.n), head, failed) ?? rest(pathname, all);
  });

const culprit = (head: string): OpenPullRequest => ({
  number: 12,
  nodeId: 'PR_12',
  draft: false,
  head: 'issue-12',
  base: 'main',
  headSha: head,
  url: `https://github.com/${repo}/pull/12`,
  autoMerge: false,
  labels: [],
});

// As the Claude Code mod does: it starts the subagent and marks the state file working.
const mod = (started: AgentRequest[]): AgentRequests => ({
  start: request => {
    started.push(request);
    writeFileSync(request.stateFile, JSON.stringify({ ...JSON.parse(readFileSync(request.stateFile, 'utf8')), state: 'working' }));
  },
  stop: () => undefined,
});

/**
 * Seen 2026-12-09: #2193 failed alone at 17:00:40 and main moved at 17:00:51. The tick must leave the fix train at the
 * head that failed, since testing it again on the newer main would retry a failed run.
 */
test('Under merge = train, a failed one-member fix train behind main is not rebuilt before its culprit is answered', async () => {
  const { origin, checkout, head, failed } = await repos();
  const github = answering(head, failed);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(git(origin, 'rev-parse', 'refs/heads/train-fix-12')).toBe(failed);
});

/** The same fix train names #12 the culprit with its failed run, so the pull request's agent starts with it. */
test("Under merge = train, a failed one-member fix train behind main starts its pull request's agent with the failed run", async () => {
  const { checkout, head, failed } = await repos();
  const github = answering(head, failed);
  const culprits = await trainCulprits({ cwd: checkout, github: github.github, repo });
  expect(culprits.get(12)?.url).toBe(`https://github.com/${repo}/actions/runs/900`);
  const started: AgentRequest[] = [];
  const tick = { github: github.github, repo, cwd: checkout, requests: mod(started) };
  expect(await tickPullRequest(tick, culprit(head))).toBe('AGENT');
  await tickPullRequest(tick, culprit(head));
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 12]]);
});

/**
 * Once its agent answered the failed run with a comment and no push, as when only flaky specs failed, main having moved
 * frees the culprit: the fix train is rebuilt on the newer main, as a held culprit rides again (#1992).
 */
test('Under merge = train, a failed one-member fix train behind main is rebuilt once its agent answered the run', async () => {
  const { origin, checkout, head, failed, main } = await repos();
  const answered = { issue: 12, body: 'Only flaky specs failed.\n\n<!-- tf:agent-comment -->', createdAt: '2026-12-09T17:20:00Z' };
  const github = answering(head, failed, [answered]);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(contains(origin, main, 'refs/heads/train-fix-12')).toBe(true);
  expect(contains(origin, head, 'refs/heads/train-fix-12')).toBe(true);
});
