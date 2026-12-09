/**
 * Agents of pull requests that closed: they stop, and their late commits go to a new pull request. PR #1789 merged
 * while its agent ran, and the agent kept editing its worktree for 14 more minutes (#1836).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, commitChange, fakeGitHub, git, repo, type Request } from '../implementors/fakes.ts';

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
  return { cwd, origin, dir, stopped, requests };
};

/**
 * tf asks for the agent to stop and marks its state file stopped, so it does no more work on a merged branch (#1836).
 */
test('A pull request that merged while its agent works has the agent stopped on the next tick', async () => {
  const { cwd, dir, stopped, requests } = agentAfterMerge();
  const fake = github();
  await tickPullRequests({ github: fake.github, repo, cwd, requests }, (_number, error) => {
    throw error;
  });
  expect(stopped).toEqual(['pr #40']);
  expect(JSON.parse(readFileSync(path.join(dir, '.state/pr/agent.json'), 'utf8')).state).toBe('stopped');
});

/**
 * Commits the stopped agent made after the merge go to a new PR off main, and the merged branch is not pushed to
 * (#1886).
 */
test("The stopped agent's commits after the merge go to a new PR into main, and the merged branch stays put", async () => {
  const { cwd, origin, dir, requests } = agentAfterMerge();
  const mergedHead = git(origin, 'rev-parse', 'fix-thing');
  commitChange(dir, '-m', 'Edit after the merge');
  const fake = github();
  await tickPullRequests({ github: fake.github, repo, cwd, requests }, (_number, error) => {
    throw error;
  });
  expect(git(origin, 'rev-parse', 'fix-thing')).toBe(mergedHead);
  const opened = fake.requests.filter(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls'));
  expect(opened).toHaveLength(1);
  const { head, base, title } = (opened[0]?.body ?? {}) as { head?: string; base?: string; title?: string };
  expect(base).toBe('main');
  expect(title).toBe('Follow up #40');
  expect(head).not.toBe('fix-thing');
  expect(git(origin, 'rev-parse', String(head))).toBe(git(dir, 'rev-parse', 'HEAD'));
});

/** A finished agent's late commits are kept the same way, as a follow-up PR into main (#1883). */
test('An agent that finished on its own after its pull request merged has its commits go to a new PR into main', async () => {
  const { cwd, origin, dir, requests } = agentAfterMerge();
  const mergedHead = git(origin, 'rev-parse', 'fix-thing');
  commitChange(dir, '-m', 'Edit after the merge');
  writeFileSync(path.join(dir, '.state/pr/agent.json'), JSON.stringify({ state: 'complete', tries: 1, agent: 'a1' }));
  const fake = github();
  await tickPullRequests({ github: fake.github, repo, cwd, requests }, (_number, error) => {
    throw error;
  });
  expect(git(origin, 'rev-parse', 'fix-thing')).toBe(mergedHead);
  const opened = fake.requests.filter(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls'));
  expect(opened).toHaveLength(1);
  const { head, base, title } = (opened[0]?.body ?? {}) as { head?: string; base?: string; title?: string };
  expect(base).toBe('main');
  expect(title).toBe('Follow up #40');
  expect(git(origin, 'rev-parse', String(head))).toBe(git(dir, 'rev-parse', 'HEAD'));
});

/** The closed pull request comes from the recent list tf already reads, so no extra per-branch read is spent on it. */
test("Stopping a closed pull request's agent reads no pull requests by branch", async () => {
  const { cwd, stopped, requests } = agentAfterMerge();
  const fake = github();
  await tickPullRequests({ github: fake.github, repo, cwd, requests }, (_number, error) => {
    throw error;
  });
  expect(stopped).toEqual(['pr #40']);
  expect(fake.requests.filter(({ url }) => new URL(url).searchParams.has('head')).map(({ url }) => url)).toEqual([]);
});

/**
 * The closed pull request comes from the recent pull request list on each tick, so a close made while tf was down
 * still stops its agent after a restart (#1859).
 */
test('A pull request that closed while tf was down has its agent stopped on the first tick after a restart', async () => {
  const { cwd, dir, stopped, requests } = agentAfterMerge();
  const fake = github();
  await tickPullRequests({ github: fake.github, repo, cwd, requests }, (_number, error) => {
    throw error;
  });
  expect(stopped).toEqual(['pr #40']);
  expect(JSON.parse(readFileSync(path.join(dir, '.state/pr/agent.json'), 'utf8')).state).toBe('stopped');
  expect(fake.requests.filter(({ url }) => new URL(url).searchParams.has('head')).map(({ url }) => url)).toEqual([]);
});
