import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, commitChange, fakeGitHub, git, repo, type Request } from '../implementors/fakes.ts';

// #1836: PR #1789 merged while its agent ran, and the agent kept editing its worktree for 14 more minutes.
// #1850: the closed pull request's number comes from gh's `pull_request.closed` event, kept by branch.

const closedPull = {
  number: 40,
  head: { ref: 'fix-thing', sha: 'abc' },
  html_url: 'https://github.com/owner/name/pull/40',
  draft: false,
  state: 'closed',
  merged_at: '2026-12-08T21:45:00Z',
};

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/pulls')) {
      return searchParams.get('state') === 'open' ? [] : [closedPull];
    }
    return {};
  });

const agentAfterMerge = () => {
  const { cwd, origin } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:fix-thing');
  const dir = path.join(cwd, '.worktrees', 'fix-thing');
  git(cwd, 'fetch', '-q', 'origin', 'fix-thing');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'fix-thing', 'origin/fix-thing');
  mkdirSync(path.join(dir, '.state/pr'), { recursive: true });
  writeFileSync(path.join(dir, '.state/pr/agent.json'), JSON.stringify({ state: 'working', tries: 1, pid: process.pid, agent: 'a1' }));
  const stopped: string[] = [];
  const requests: AgentRequests = {
    start: () => undefined,
    stop: name => {
      stopped.push(name);
    },
  };
  const closed = new Map([['fix-thing', 40]]);
  return { cwd, origin, dir, stopped, requests, closed };
};

test('A pull request that merged while its agent works has the agent stopped on the next tick', async () => {
  const { cwd, dir, stopped, requests, closed } = agentAfterMerge();
  const fake = github();
  await tickPullRequests({ github: fake.github, repo, cwd, requests, closed }, (_number, error) => {
    throw error;
  });
  expect(stopped).toEqual(['pr #40']);
  expect(JSON.parse(readFileSync(path.join(dir, '.state/pr/agent.json'), 'utf8')).state).toBe('stopped');
});

test("The stopped agent's commits after the merge are kept under refs/tf/undelivered, not pushed", async () => {
  const { cwd, origin, dir, requests, closed } = agentAfterMerge();
  const mergedHead = git(origin, 'rev-parse', 'fix-thing');
  commitChange(dir, '-m', 'Edit after the merge');
  await tickPullRequests({ github: github().github, repo, cwd, requests, closed }, (_number, error) => {
    throw error;
  });
  expect(git(origin, 'rev-parse', 'fix-thing')).toBe(mergedHead);
  expect(git(dir, 'rev-parse', 'refs/tf/undelivered/fix-thing')).toBe(git(dir, 'rev-parse', 'HEAD'));
});

test("Stopping a closed pull request's agent reads no pull requests by branch", async () => {
  const { cwd, stopped, requests, closed } = agentAfterMerge();
  const fake = github();
  await tickPullRequests({ github: fake.github, repo, cwd, requests, closed }, (_number, error) => {
    throw error;
  });
  expect(stopped).toEqual(['pr #40']);
  expect(fake.requests.filter(({ url }) => new URL(url).searchParams.has('head')).map(({ url }) => url)).toEqual([]);
});
