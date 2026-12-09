/** Delivery when a pull request's agent and its issue share a worktree (#1768). */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueMachines } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { type OpenPullRequest, tickPullRequest } from '../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, commitChange, fakeGitHub, git, repo, type Request } from './implementors/fakes.ts';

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

const pr: OpenPullRequest = {
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'issue-12',
  base: 'main',
  headSha: 'abc',
  url: `https://github.com/${repo}/pull/40`,
  autoMerge: false,
  labels: [],
};

const writeState = (dir: string, file: string, state: object) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), JSON.stringify(state));
};

/**
 * The issue's machine once pushed the PR agent's commits, so the PR's machine found none and posted "The agent finished with no
 * commits". Now the issue side pushes nothing, and the PR's machine delivers its own agent's commits without a comment (#1768).
 */
test("A pull request agent's finished commits are pushed by its own machine, which posts no comment", async () => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  git(dir, 'push', '-q', '-u', 'origin', 'issue-12');
  const before = git(origin, 'rev-parse', 'issue-12');
  commitChange(dir, '-m', 'Fix the failing spec');
  mkdirSync(path.join(dir, '.state'), { recursive: true });
  writeFileSync(path.join(dir, '.state/.gitignore'), '*\n');
  writeState(dir, '.state/agent/agent.json', { state: 'complete', tries: 1 });
  writeState(dir, '.state/pr/agent.json', { state: 'complete', tries: 1 });

  const source = events();
  const issueSide = fakeGitHub(({ method, url }) => (method === 'GET' || url.endsWith('/labels') ? [] : {}));
  const machines = issueMachines({
    events: source as never,
    github: issueSide.github,
    repo,
    cwd,
    launch: () => async () => undefined,
    onError: () => undefined,
  });
  source.emit('issues.opened', {
    number: 12,
    title: 'Issue 12',
    body: '',
    state: 'open',
    labels: ['claim', 'red'],
    author: 'kevin',
    url: `https://github.com/${repo}/issues/12`,
  });
  for (let tick = 0; tick < 3; tick += 1) {
    await machines.tick();
  }
  machines.stop();
  expect(git(origin, 'rev-parse', 'issue-12')).toBe(before);

  const prSide = fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: 'blocked' };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    return {};
  });
  await tickPullRequest({ github: prSide.github, repo, cwd, requests: { start: () => undefined, stop: () => undefined } }, pr);
  expect(git(origin, 'log', '-1', '--format=%s', 'issue-12')).toBe('Fix the failing spec');
  expect(prSide.requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/comments'))).toEqual([]);
});
