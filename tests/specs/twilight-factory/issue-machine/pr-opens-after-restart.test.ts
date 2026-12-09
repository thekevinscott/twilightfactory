/**
 * The loop restarted part-way through four deliveries. Each branch was pushed, and no pull request opened for 4
 * minutes: GitHub had stalled an answer, and every write in the process waited in one line behind it (#1842).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import * as gh from 'twilight-gh';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, commitChange, git, type Request, repo } from '../implementors/fakes.ts';

const TOKEN = 'token-1842';

const answer = ({ url, body }: Request) => {
  if (/\/pulls(?:\?|$)/.test(url)) {
    return [];
  }
  if (!url.endsWith('/graphql')) {
    return {};
  }
  const query = String(body?.query);
  if (query.includes('RepositoryId')) {
    return { data: { repository: { id: 'R_1' } } };
  }
  if (query.includes('PullRequestCreate')) {
    return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
  }
  return { data: {} };
};

/**
 * One stalled GitHub write must not hold up the others. After a restart, a finished agent's branch gets its pull
 * request while another write still hangs.
 */
test("A complete agent's pushed branch gets its PR within one tick of a loop restart while GitHub stalls another write", { timeout: 60_000 }, async () => {
  vi.stubEnv('TF_GITHUB_STALL_MS', '2000');
  const { cwd } = checkout();
  // What the old loop left: the agent complete with a commit, its branch pushed, its PR never created.
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', '--no-track', dir, '-b', 'issue-12', 'origin/main');
  mkdirSync(path.join(dir, '.state', 'agent'), { recursive: true });
  writeFileSync(path.join(dir, '.state', '.gitignore'), '*\n');
  writeFileSync(path.join(dir, '.state/agent/agent.json'), JSON.stringify({ state: 'complete', tries: 1 }));
  commitChange(dir, '-m', 'Fix the thing');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');

  // Another machine's write that GitHub never answers.
  let stalled = false;
  const stalling = gh.client(TOKEN, {
    request: {
      fetch: () =>
        new Promise<Response>(() => {
          stalled = true;
        }),
    },
  });
  void gh.commentOnIssue(stalling, repo, 99, 'stalled').catch(() => undefined);
  await vi.waitFor(() => expect(stalled).toBe(true), { timeout: 5000 });

  const requests: Request[] = [];
  const fetch = async (url: string, init: { method?: string; body?: string }) => {
    const request = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body) : undefined };
    requests.push(request);
    return Response.json(answer(request), { status: request.method === 'GET' ? 200 : 201 });
  };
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
    github: gh.client(TOKEN, { request: { fetch } }),
    repo,
    cwd,
    launch: () => async () => undefined,
    onError: () => undefined,
  });
  void machines.tick();
  const created = () => requests.some(({ body }) => String(body?.query).includes('PullRequestCreate'));
  await vi.waitFor(() => expect(created()).toBe(true), { timeout: 15_000, interval: 100 });
  machines.stop();
  vi.unstubAllEnvs();
});
