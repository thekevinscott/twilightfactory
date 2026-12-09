/**
 * Under merge = "train", a failed train with more than one pull request splits into fix trains, and a failed train with
 * one sends that pull request back to its agent with the failure (#1856). Before, both waited forever.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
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

// An origin with main, each pull request's branch and pull/<n>/head ref, and `train` built from main with all of
// them; and tf's checkout of it under merge = "train".
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-failed-train-'));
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
    git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${number}/head`, `HEAD:refs/heads/issue-${number}`);
    return { number, head };
  });
  git(author, 'checkout', '-q', '-B', 'train', 'origin/main');
  for (const { number, head } of heads) {
    git(author, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${number}`, head);
  }
  git(author, 'push', '-q', 'origin', 'HEAD:train');
  const train = git(author, 'rev-parse', 'HEAD');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return { origin, checkout, heads, train };
};

const TRAIN_PR = 40;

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
  display_title: 'Tests (plain)',
  html_url: `https://github.com/${repo}/actions/runs/900`,
});

interface Head {
  number: number;
  head: string;
}

const graphql = (heads: Head[], query: string) =>
  query.includes('Conflicts')
    ? { data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } } }
    : { data: {} };

const pullList = (heads: Head[], trainHead: string, method: string) =>
  method === 'GET'
    ? [...heads.map(({ number, head }) => pull(number, `issue-${number}`, head, false)), pull(TRAIN_PR, 'train', trainHead, true)]
    : { number: 50, node_id: 'PR_50', html_url: `https://github.com/${repo}/pull/50`, draft: false };

const onePull = (heads: Head[], trainHead: string, number: number) => {
  if (number === TRAIN_PR) {
    return { ...pull(TRAIN_PR, 'train', trainHead, true), body: 'A train.', mergeable_state: 'clean' };
  }
  const feeder = heads.find(each => each.number === number);
  return feeder ? { ...pull(feeder.number, `issue-${feeder.number}`, feeder.head, false), body: '', mergeable_state: 'clean' } : undefined;
};

interface IssueComment {
  issue: number;
  body: string;
  createdAt: string;
}

const rest = (pathname: string, comments: IssueComment[]) => {
  if (pathname.endsWith('/comments') || pathname.endsWith('/reviews')) {
    const issue = Number(/\/issues\/(?<n>\d+)\/comments$/.exec(pathname)?.groups?.n);
    return comments
      .filter(comment => comment.issue === issue)
      .map(({ body, createdAt }, index) => ({ id: 700 + index, body, created_at: createdAt, user: { type: 'User' } }));
  }
  return pathname.includes('/commits/') ? { commit: { committer: { date: '2026-12-08T09:00:00Z' } }, check_runs: [] } : {};
};

// GitHub as it stands after the train's tests run failed: the feeders without auto-merge, the train PR with it.
const answering = (heads: Head[], trainHead: string, comments: IssueComment[] = []) =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return graphql(heads, String(body?.query));
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 1, workflow_runs: searchParams.get('head_sha') === trainHead ? [failedRun(trainHead)] : [] };
    }
    if (pathname.endsWith('/pulls')) {
      return pullList(heads, trainHead, method);
    }
    const one = onePull(heads, trainHead, Number(/\/pulls\/(?<n>\d+)$/.exec(pathname)?.groups?.n));
    if (one) {
      return one;
    }
    return rest(pathname, comments);
  });

/**
 * The loop's train tick runs the split, so a failed batch moves on its own. Each half gets its own `train-fix-*`
 * branch.
 */
test('Under merge = train, one tick on a failed two-member train creates two train-fix-* branches', async () => {
  const { origin, checkout, heads, train } = repos([12, 15]);
  const github = answering(heads, train);
  await trainTick({ cwd: checkout, github: github.github, repo });
  const branches = git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/train-fix-*').split('\n').filter(Boolean);
  expect(branches.toSorted()).toEqual(['train-fix-12', 'train-fix-15']);
});

// As the Claude Code mod does: it starts the subagent and marks the state file working.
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

const mod = (started: AgentRequest[]): AgentRequests => ({
  start: request => {
    started.push(request);
    writeFileSync(request.stateFile, JSON.stringify({ ...JSON.parse(readFileSync(request.stateFile, 'utf8')), state: 'working' }));
  },
  stop: () => undefined,
});

/**
 * A train of one names its pull request as the culprit. Its agent starts once, and its task links the failed run so it
 * can see what broke.
 */
test("Under merge = train, a failed one-member train starts its pull request's agent, whose task carries the failure", async () => {
  const { checkout, heads, train } = repos([12]);
  const [{ head }] = heads as [{ number: number; head: string }];
  const github = answering(heads, train);
  const started: AgentRequest[] = [];
  const tick = { github: github.github, repo, cwd: checkout, requests: mod(started) };
  const pr = culprit(head);
  expect(await tickPullRequest(tick, pr)).toBe('AGENT');
  await tickPullRequest(tick, pr);
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 12]]);
  const prompt = await agentPrompt(github.github, repo, 'pr', 12, checkout);
  expect(prompt).toContain(`https://github.com/${repo}/actions/runs/900`);
});

// tf's comment on #12 when its agent finished with nothing to change, as posted from its comment.md.
const answered = (createdAt: string): IssueComment => ({ issue: 12, body: 'Only flaky specs failed.\n\n<!-- tf:agent-comment -->', createdAt });

/**
 * A culprit stays named until its agent pushes or main moves (#1992). Once its agent answered the failed run with a
 * comment, the pull request must not start it again, or it would post the same comment on every tick (#2048).
 */
test("Under merge = train, a culprit whose agent commented after the failed run doesn't start its agent again", async () => {
  const { checkout, heads, train } = repos([12]);
  const [{ head }] = heads as [{ number: number; head: string }];
  const github = answering(heads, train, [answered('2026-12-08T11:00:00Z')]);
  const started: AgentRequest[] = [];
  const tick = { github: github.github, repo, cwd: checkout, requests: mod(started) };
  const pr = culprit(head);
  expect(await tickPullRequest(tick, pr)).not.toBe('AGENT');
  expect(await tickPullRequest(tick, pr)).not.toBe('AGENT');
  expect(started).toEqual([]);
});

/**
 * A tf comment from before the failed run answered an older failure, so the new run still starts the culprit's agent
 * (#2048).
 */
test('Under merge = train, a culprit whose last tf comment predates the failed run starts its agent', async () => {
  const { checkout, heads, train } = repos([12]);
  const [{ head }] = heads as [{ number: number; head: string }];
  const github = answering(heads, train, [answered('2026-12-08T10:00:00Z')]);
  const started: AgentRequest[] = [];
  const tick = { github: github.github, repo, cwd: checkout, requests: mod(started) };
  const pr = culprit(head);
  expect(await tickPullRequest(tick, pr)).toBe('AGENT');
  await tickPullRequest(tick, pr);
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 12]]);
});
