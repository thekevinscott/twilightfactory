import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, fakeGitHub, git, repo, type Request } from '../implementors/fakes.ts';

// #1768: a run-ci pull request's agent finished and tf pushed its branch. Its own tests run then failed, and "Main is
// green" failed on its head after that run finished. The next tick starts a new agent on it.

const pr: OpenPullRequest = {
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: `https://github.com/${repo}/pull/40`,
  autoMerge: false,
  labels: ['run-ci'],
};

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: 'blocked' };
    }
    if (pathname.endsWith('/comments')) {
      return [{ body: 'The agent finished with no commits and nothing to say.\n\n<!-- tf:agent-comment -->', created_at: '2026-12-01T00:10:00Z' }];
    }
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: 1, workflow_runs: [{ id: 1, status: 'completed', conclusion: 'failure', head_sha: 'abc', updated_at: '2026-12-01T00:30:00Z' }] };
    }
    if (pathname.includes('/commits/')) {
      return {
        commit: { committer: { date: '2026-12-01T00:00:00Z' } },
        check_runs: [{ name: 'Main is green', status: 'completed', conclusion: 'failure', completed_at: '2026-12-01T00:35:00Z' }],
      };
    }
    return {};
  });

test('A run-ci pull request whose finished agent was pushed starts a new agent once its own run and its gate fail', async () => {
  const { cwd } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:fix-thing');
  git(cwd, 'fetch', '-q', 'origin', 'fix-thing');
  const dir = path.join(cwd, '.worktrees', 'fix-thing');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'fix-thing', 'origin/fix-thing');
  const stateFile = path.join(dir, '.state/pr/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, finished: true }));
  const started: AgentRequest[] = [];
  const requests: AgentRequests = {
    start: request => {
      started.push(request);
      writeFileSync(request.stateFile, JSON.stringify({ ...JSON.parse(readFileSync(request.stateFile, 'utf8')), state: 'working' }));
    },
    stop: () => undefined,
  };
  const fake = github();
  expect(await tickPullRequest({ github: fake.github, repo, cwd, requests }, pr)).toBe('AGENT');
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 40]]);
});
