/** Under merge = "train", a train lands the issue's pull request, so tf's loop opens it without auto-merge (#1864). */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import * as gh from 'twilight-gh';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, git, type Request, repo } from '../implementors/fakes.ts';

const answer = ({ url, body }: Request) => {
  if (/\/pulls(?:\?|$)/.test(url)) {
    return [];
  }
  if (url.endsWith('/pulls/40')) {
    return { node_id: 'PR_40', draft: false };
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
 * The loop never passed the merge setting to an issue's delivery, so it turned auto-merge on under trains too. That let
 * a pull request land beside the train, untested with its batch.
 */
test('Under merge = train, delivering an issue opens its pull request without auto-merge', { timeout: 60_000 }, async () => {
  const { cwd } = checkout();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), 'merge = "train"\n');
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
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the thing');
  writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), state: 'complete' }));
  await machines.tick();
  const created = () => requests.some(({ body }) => String(body?.query).includes('PullRequestCreate'));
  await vi.waitFor(() => expect(created()).toBe(true), { timeout: 10_000, interval: 50 });
  await sleep(2000);
  machines.stop();
  const queries = requests.map(({ body }) => String(body?.query ?? '').match(/(?:query|mutation) (?<name>\w+)/)?.groups?.name).filter(Boolean);
  expect(queries).not.toContain('EnableAutoMerge');
});
