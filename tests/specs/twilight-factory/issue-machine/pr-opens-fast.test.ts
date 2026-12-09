/**
 * A finished agent's pull request opens within seconds, even while the loop's background sweep is busy with GitHub
 * (#1324).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import * as gh from 'twilight-gh';
import { closeSuperseded } from '../../../../packages/twilight-factory/src/agent-owner.ts';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, git, type Request, repo } from '../implementors/fakes.ts';

const answer = ({ url, body }: Request) => {
  if (/\/pulls(?:\?|$)/.test(url)) {
    return [];
  }
  if (!url.endsWith('/graphql')) {
    return {};
  }
  const query = String(body?.query);
  if (query.includes('IssuePullRequests')) {
    return { data: { repository: { issue: { closedByPullRequestsReferences: { nodes: [] } } } } };
  }
  if (query.includes('RepositoryId')) {
    return { data: { repository: { id: 'R_1' } } };
  }
  if (query.includes('PullRequestCreate')) {
    return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
  }
  return { data: {} };
};

/**
 * Once a minute the loop checks every issue worktree for a superseded pull request, one GraphQL read each (#1324). The
 * throttle spaced those a second apart, so with 35 worktrees a finished agent waited about half a minute. Its delivery
 * must not queue behind the sweep.
 */
test("An agent's PR opens within seconds of its state file turning complete while the loop checks every worktree", { timeout: 60_000 }, async () => {
  const { cwd } = checkout();
  const requests: Request[] = [];
  const fetch = async (url: string, init: { method?: string; body?: string }) => {
    const request = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body) : undefined };
    requests.push(request);
    return Response.json(answer(request), { status: request.method === 'GET' ? 200 : 201 });
  };
  const github = gh.client('token', { request: { fetch } }, { paced: false });
  const machines = issueMachines({
    events: {
      on: (type: string, handler: (event: unknown) => void) => {
        if (type === 'issues') {
          handler({
            type: 'issues.opened',
            key: '',
            via: 'poll',
            data: { number: 12, title: 'Issue 12', body: '', state: 'open', labels: ['claim'], author: 'kevin', url: '' },
          });
        }
        return () => undefined;
      },
    } as never,
    github,
    repo,
    cwd,
    launch: () => async (_worktree, file, seen) => {
      const state = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
    },
    onError: () => undefined,
  });
  await machines.tick();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  const stateFile = path.join(dir, '.state/agent/agent.json');
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'working' });
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the thing');
  // As the loop's agents.tend does each refresh, for 30 issue worktrees.
  let swept = false;
  const tend = gh.client(
    'token',
    {
      request: {
        fetch: (url: string, init: { method?: string; body?: string }) => {
          swept = true;
          return fetch(url, init);
        },
      },
    },
    { paced: false, background: true },
  );
  const sweep = Promise.all(Array.from({ length: 30 }, (_, n) => closeSuperseded(tend, repo, [100 + n])));
  await vi.waitFor(() => expect(swept).toBe(true), { timeout: 5000 });
  writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), state: 'complete' }));
  const created = () => requests.some(({ body }) => String(body?.query).includes('PullRequestCreate'));
  // Its own four GraphQL calls, a second apart, and no tick.
  await vi.waitFor(() => expect(created()).toBe(true), { timeout: 8000, interval: 50 });
  machines.stop();
  await sweep;
});
