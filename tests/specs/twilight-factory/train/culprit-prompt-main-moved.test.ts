/**
 * A culprit's agent must start with the failed train run that named it, even when main moves between the tick that
 * named it and the start of its agent. #2189 lost its failures that way: its agent only merged main, pushed, and the
 * pull request rode the next train with the failure unfixed (#2211).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

const PR = 12;
const FIX_PR = 40;
const FIX = `train-fix-${PR}`;

// An origin with main, the pull request's branch and pull/<n>/head ref, and its fix train built from main; and tf's
// checkout of it under merge = "train".
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-culprit-prompt-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-B', `issue-${PR}`, 'origin/main');
  const head = commit(author, `pr-${PR}.txt`);
  git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${PR}/head`, `HEAD:refs/heads/issue-${PR}`);
  git(author, 'checkout', '-q', '-B', FIX, 'origin/main');
  git(author, 'merge', '-q', '--no-ff', '-m', `Fix train: pull request #${PR}`, head);
  git(author, 'push', '-q', 'origin', `HEAD:${FIX}`);
  const fix = git(author, 'rev-parse', 'HEAD');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  // Another train lands on main.
  const moveMain = () => {
    git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
    commit(author, 'other.txt');
    git(author, 'push', '-q', 'origin', 'HEAD:main');
  };
  return { checkout, head, fix, moveMain };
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
  created_at: '2026-12-08T10:00:00Z',
  run_started_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:30:00Z',
  head_sha: sha,
  display_title: 'Tests (plain)',
  html_url: `https://github.com/${repo}/actions/runs/900`,
});

// Each pull request and the fix train as GitHub lists them, and as it answers a read of one.
const pulls = (head: string, fix: string) => [pull(PR, `issue-${PR}`, head), pull(FIX_PR, FIX, fix)];

const onePull = (head: string, fix: string, pathname: string) => {
  const number = Number(/\/pulls\/(?<n>\d+)$/.exec(pathname)?.groups?.n);
  const found = pulls(head, fix).find(each => each.number === number);
  return found && { ...found, body: '', mergeable_state: 'clean' };
};

const rest = (pathname: string) => {
  if (pathname.endsWith('/comments') || pathname.endsWith('/reviews')) {
    return [];
  }
  return pathname.includes('/commits/') ? { commit: { committer: { date: '2026-12-08T09:00:00Z' } }, check_runs: [] } : {};
};

// GitHub after the fix train's tests failed with the pull request alone on it.
const answering = (head: string, fix: string) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return { data: { repository: { pullRequests: { nodes: [{ number: PR, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }] } } } };
    }
    if (pathname.endsWith('/actions/workflows/train-tests.yml/runs')) {
      return { total_count: 1, workflow_runs: searchParams.get('head_sha') === fix ? [failedRun(fix)] : [] };
    }
    if (pathname.endsWith('/pulls')) {
      return pulls(head, fix);
    }
    return onePull(head, fix, pathname) ?? rest(pathname);
  });

const mod = (started: AgentRequest[]): AgentRequests => ({
  start: request => {
    started.push(request);
    writeFileSync(request.stateFile, JSON.stringify({ ...JSON.parse(readFileSync(request.stateFile, 'utf8')), state: 'working' }));
  },
  stop: () => undefined,
});

const culprit = (head: string): OpenPullRequest => ({
  number: PR,
  nodeId: `PR_${PR}`,
  draft: false,
  head: `issue-${PR}`,
  base: 'main',
  headSha: head,
  url: `https://github.com/${repo}/pull/${PR}`,
  autoMerge: false,
  labels: [],
});

/**
 * The tick names the pull request the culprit and asks for its agent. Main moves before the agent's task is read, as
 * another train lands. The task must still carry the failed run, or the agent has nothing to fix (#2211).
 */
test("A culprit's agent task carries its failed train run though main moved after it was named", async () => {
  const { checkout, head, fix, moveMain } = repos();
  const github = answering(head, fix);
  const started: AgentRequest[] = [];
  const tick = { github: github.github, repo, cwd: checkout, requests: mod(started) };
  expect(await tickPullRequest(tick, culprit(head))).toBe('AGENT');
  await tickPullRequest(tick, culprit(head));
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', PR]]);
  moveMain();
  const prompt = await agentPrompt(github.github, repo, 'pr', PR, checkout);
  expect(prompt).toContain(`https://github.com/${repo}/actions/runs/900`);
});
