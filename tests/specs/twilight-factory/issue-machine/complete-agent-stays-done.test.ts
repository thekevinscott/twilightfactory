import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, fakeGitHub, repo } from '../implementors/fakes.ts';

// #1450: a finished agent whose comment tf posted, on an issue still labeled claim and complete, is not started again
// when the only comment since its `seen` is tf's own.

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
        if (type === listened || type.startsWith(`${listened}.`)) { handler({ type, key: '', data, via: 'poll' }); }
      }
    },
  };
};

const issue = (number: number, labels: string[] = []) =>
  ({ number, title: `Issue ${number}`, body: '', state: 'open', labels, author: 'kevin', url: `https://github.com/${repo}/issues/${number}` });

test('A complete agent with only tf\'s own comment since seen does not restart', async () => {
  const { cwd } = checkout();
  const source = events();
  const { github, requests } = fakeGitHub(({ method, url }) => (method === 'GET' || url.endsWith('/labels') ? [] : {}));
  const launched: string[] = [];
  const errors: unknown[] = [];
  const machines = issueMachines({
    events: source as never,
    github,
    repo,
    cwd,
    launch: () => async (worktree, stateFile, seen) => {
      launched.push(path.relative(worktree, stateFile));
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      writeFileSync(stateFile, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
    },
    onError: error => { errors.push(error); },
  });
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);

  const dir = path.join(cwd, '.worktrees', 'issue-12');
  const agentFile = path.join(dir, '.state/agent/agent.json');
  writeFileSync(path.join(dir, '.state/agent/comment.md'), 'Nothing to change.\n');
  const { pid: _, ...finished } = JSON.parse(readFileSync(agentFile, 'utf8'));
  writeFileSync(agentFile, JSON.stringify({ ...finished, state: 'complete', seen: '2026-12-07T23:00:00Z' }));
  await machines.tick();

  const posted = requests.find(({ method, url }) => method === 'POST' && url.endsWith('/issues/12/comments'));
  expect(posted?.body?.body).toContain('Nothing to change.');
  source.emit('issue_comment.created', { issue: 12, id: 3, body: posted?.body?.body, author: 'thekevinbot', url: '', createdAt: '2026-12-07T23:10:00Z' });
  source.emit('issues.labeled', { ...issue(12, ['claim', 'complete']), label: 'complete' });
  for (let tick = 0; tick < 5; tick += 1) { await machines.tick(); }

  expect(launched).toEqual(['.state/agent/agent.json']);
  expect(requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/issues/12/comments'))).toHaveLength(1);
  expect(JSON.parse(readFileSync(agentFile, 'utf8'))).toMatchObject({ state: 'complete', tries: 1 });
  expect(errors).toEqual([]);
  machines.stop();
});
