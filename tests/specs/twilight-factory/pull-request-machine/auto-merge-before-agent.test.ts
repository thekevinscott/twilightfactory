/**
 * Auto-merge goes off before a pull request's agent starts. A pull request could merge between the tick that started
 * its agent and the one that turned auto-merge off (#1198).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, fakeGitHub, git, repo, type Request } from '../implementors/fakes.ts';

const pr: OpenPullRequest = {
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: true,
  labels: [],
};

const github = (mergeable: string, comments: object[] = []) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: mergeable };
    }
    if (pathname.endsWith('/comments')) {
      return comments;
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

const queries = (requests: Request[]) => requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query));

/** That tick only turns auto-merge off: no worktree and no agent yet, so nothing can merge under a working agent. */
test('A conflicted pull request with auto-merge on has it turned off before its agent machine starts', async () => {
  const { cwd } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:fix-thing');
  const fake = github('dirty');
  const started: AgentRequest[] = [];
  const requests: AgentRequests = {
    start: request => {
      started.push(request);
    },
    stop: () => undefined,
  };
  expect(await tickPullRequest({ github: fake.github, repo, cwd, requests }, pr)).toBe('DISABLE_AUTOMERGE');
  expect(queries(fake.requests)).toEqual([expect.stringContaining('disablePullRequestAutoMerge')]);
  expect(existsSync(path.join(cwd, '.worktrees', 'fix-thing'))).toBe(false);
  expect(started).toEqual([]);
});

/** New comments call for an agent too, so they take the same first step. */
test('A pull request with new comments and auto-merge on has it turned off first', async () => {
  const fake = github('clean', [{ body: 'Please rename it', created_at: '2026-12-02T00:00:00Z' }]);
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr)).toBe('DISABLE_AUTOMERGE');
});
