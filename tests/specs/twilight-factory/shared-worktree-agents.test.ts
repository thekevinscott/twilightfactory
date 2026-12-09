/**
 * An issue and its pull request share `.worktrees/issue-<N>`, and one agent at a time works there (#1489). tf reads the other
 * agent's state file from that worktree into each machine (#1537).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequest, AgentRequests } from '../../../packages/twilight-factory/src/agent-requests.ts';
import { issueMachines } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, fakeGitHub, git, repo, type Request } from './implementors/fakes.ts';

const working = (cwd: string, branch: string, stateFile: string) => {
  git(cwd, 'worktree', 'add', '-q', path.join('.worktrees', branch), '-b', branch);
  const file = path.join(cwd, '.worktrees', branch, stateFile);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ state: 'working', pid: process.pid, tries: 1 }));
};

const pr = (autoMerge: boolean): OpenPullRequest => ({
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'issue-12',
  base: 'main',
  headSha: 'abc',
  url: `https://github.com/${repo}/pull/40`,
  autoMerge,
  labels: [],
});

const conflicted = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: 'dirty' };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

const graphql = (requests: Request[]) => requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query));

const tickWhileIssueAgentWorks = async (autoMerge: boolean) => {
  const { cwd } = checkout();
  working(cwd, 'issue-12', '.state/agent/agent.json');
  const fake = conflicted();
  const started: AgentRequest[] = [];
  const requests: AgentRequests = {
    start: request => {
      started.push(request);
    },
    stop: () => undefined,
  };
  const state = await tickPullRequest({ github: fake.github, repo, cwd, requests }, pr(autoMerge));
  return { state, started, queries: graphql(fake.requests) };
};

/**
 * A conflicted pull request would normally start an agent to merge `main` in. With the issue's agent working in the same worktree,
 * it only turns auto-merge off and waits.
 */
test('A conflicted pull request with auto-merge on turns it off and starts no agent while its issue agent works', async () => {
  const { state, started, queries } = await tickWhileIssueAgentWorks(true);
  expect(state).toBe('DISABLE_AUTOMERGE');
  expect(queries).toEqual([expect.stringContaining('disablePullRequestAutoMerge')]);
  expect(started).toEqual([]);
});

/** With auto-merge already off, the pull request just waits for the issue's agent to finish. */
test('A conflicted pull request with auto-merge off keeps it off and starts no agent while its issue agent works', async () => {
  const { state, started, queries } = await tickWhileIssueAgentWorks(false);
  expect(state).toBe('WAIT');
  expect(queries).toEqual([]);
  expect(started).toEqual([]);
});

type Handler = (event: { type: string; key: string; data: unknown; via: 'poll' }) => unknown;

const events = () => {
  const handlers: [string, Handler][] = [];
  return {
    on: (type: string, handler: Handler) => {
      handlers.push([type, handler]);
      return () => undefined;
    },
    emit: (type: string, data: unknown) => {
      for (const [listened, handler] of handlers) {
        if (type === listened || type.startsWith(`${listened}.`)) {
          handler({ type, key: '', data, via: 'poll' });
        }
      }
    },
  };
};

/**
 * The agent implementor refuses to start beside a working agent (#1499), so the issue never writes a state file of its own, launches
 * nothing and writes nothing to GitHub.
 */
test('A claimed issue starts no agent while its pull request agent works in the worktree', async () => {
  const { cwd } = checkout();
  working(cwd, 'issue-12', '.state/pr/agent.json');
  const source = events();
  const { github, requests } = fakeGitHub(({ method, url }) => (method === 'GET' || url.endsWith('/labels') ? [] : {}));
  const launched: string[] = [];
  const errors: unknown[] = [];
  const machines = issueMachines({
    events: source as never,
    github,
    repo,
    cwd,
    launch: () => async (_worktree, stateFile) => {
      launched.push(stateFile);
    },
    onError: error => {
      errors.push(error);
    },
  });
  source.emit('issues.opened', {
    number: 12,
    title: 'Issue 12',
    body: '',
    state: 'open',
    labels: ['claim'],
    author: 'kevin',
    url: `https://github.com/${repo}/issues/12`,
  });
  for (let tick = 0; tick < 3; tick += 1) {
    await machines.tick();
  }
  expect(existsSync(path.join(cwd, '.worktrees/issue-12/.state/agent/agent.json'))).toBe(false);
  expect(launched).toEqual([]);
  expect(requests.filter(({ method }) => method !== 'GET')).toEqual([]);
  expect(errors).toEqual([]);
  machines.stop();
});
