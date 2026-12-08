import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { pullRequestAgentPrompt } from '../../../../packages/twilight-factory/src/pull-request-agent.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, fakeGitHub, git, type Request, repo } from '../implementors/fakes.ts';

// #1620: the fixer never ends with no commits while its run-ci PR fails. tf posts nothing and starts it again.

const fixer = (): OpenPullRequest => ({
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: false,
  labels: ['run-ci'],
});

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: 1, workflow_runs: [{ id: 1, status: 'completed', conclusion: 'failure', head_sha: 'abc', updated_at: '2026-12-04T00:00:00Z' }] };
    }
    if (/\/pulls\/\d+$/.test(pathname)) { return { mergeable_state: 'blocked' }; }
    if (pathname.endsWith('/comments')) { return []; }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } }, check_runs: [{ name: 'Main is green', status: 'completed', conclusion: 'failure', completed_at: '2026-12-31T00:00:00Z' }] };
    }
    return {};
  });

const mod = (started: AgentRequest[]): AgentRequests => ({
  start: request => {
    started.push(request);
    const seen = request.seen === undefined ? {} : { seen: request.seen };
    writeFileSync(request.stateFile, JSON.stringify({ ...JSON.parse(readFileSync(request.stateFile, 'utf8')), state: 'working', ...seen }));
  },
  stop: () => undefined,
});

const fixerAt = (state: object) => {
  const { cwd } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:fix-thing');
  const dir = path.join(cwd, '.worktrees', 'fix-thing');
  git(cwd, 'fetch', '-q', 'origin', 'fix-thing');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'fix-thing', 'origin/fix-thing');
  mkdirSync(path.join(dir, '.state/pr'), { recursive: true });
  writeFileSync(path.join(dir, '.state/pr/agent.json'), JSON.stringify(state));
  writeFileSync(path.join(dir, '.state/pr/comment.md'), 'The failures come from main, not from this branch.');
  const fake = github();
  const started: AgentRequest[] = [];
  return { fake, started, tick: { github: fake.github, repo, cwd, requests: mod(started) } };
};

const posted = (requests: Request[]) => requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/comments'));

test("A run-ci pull request's agent that finishes with no commits on a failed run posts nothing and starts again (#1620)", async () => {
  const { fake, started, tick } = fixerAt({ state: 'complete', tries: 1, seen: '2026-12-05T00:00:00Z' });
  await tickPullRequest(tick, fixer());
  await tickPullRequest(tick, fixer());
  expect(posted(fake.requests)).toEqual([]);
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 40]]);
});

test('A run-ci pull request whose agent already commented starts it again on its failed run (#1620)', async () => {
  const { fake, started, tick } = fixerAt({ state: 'complete', tries: 1, finished: true, seen: '2026-12-01T00:00:00Z' });
  expect(await tickPullRequest(tick, fixer())).toBe('AGENT');
  await tickPullRequest(tick, fixer());
  expect(posted(fake.requests)).toEqual([]);
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 40]]);
});

test("A run-ci pull request's prompt on a failed run fixes failures main shares and has no comment exit (#1620)", () => {
  const prompt = pullRequestAgentPrompt(fixer(), [], 'tests run 1 failed');
  expect(prompt).not.toContain('comment.md');
  expect(prompt).toContain('Failures that also fail on main are yours to fix');
});
