/**
 * A stopped agent on an issue labeled icebox, with claim removed, is not started again on a tick, a new comment, a new
 * commit or a dead process (#1435, from #1358).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, fakeGitHub, git, repo } from '../implementors/fakes.ts';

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

const issue = (number: number, labels: string[] = []) => ({
  number,
  title: `Issue ${number}`,
  body: '',
  state: 'open',
  labels,
  author: 'kevin',
  url: `https://github.com/${repo}/issues/${number}`,
});

/**
 * A stopped agent's state file reads either as working with its process gone, or as complete. Either way, an iceboxed
 * issue is on hold, so nothing that would normally restart an agent may wake it.
 */
test.each([
  ['working, its process dead', { state: 'working', pid: undefined }],
  ['complete', { state: 'complete' }],
])('A stopped agent (%s) on an iceboxed, unclaimed issue stays stopped', async (_, stoppedAs) => {
  const { cwd } = checkout();
  const source = events();
  const launched: string[] = [];
  const errors: unknown[] = [];
  const machines = issueMachines({
    events: source as never,
    github: fakeGitHub().github,
    repo,
    cwd,
    launch: () => async (worktree, stateFile, seen) => {
      launched.push(path.relative(worktree, stateFile));
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      writeFileSync(stateFile, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
    },
    onError: error => {
      errors.push(error);
    },
  });
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);

  source.emit('issues.unlabeled', { ...issue(12), label: 'claim' });
  source.emit('issues.labeled', { ...issue(12, ['icebox']), label: 'icebox' });
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  const agentFile = path.join(dir, '.state/agent/agent.json');
  writeFileSync(agentFile, JSON.stringify({ ...JSON.parse(readFileSync(agentFile, 'utf8')), ...stoppedAs, seen: '2026-12-01T00:00:00Z' }));

  await machines.tick();
  await machines.tick();
  source.emit('issue_comment.created', { issue: 12, id: 3, body: 'Later thoughts.', author: 'kevin', url: '', createdAt: '2099-01-01T00:00:00Z' });
  await machines.tick();
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'A new commit');
  await machines.tick();
  await machines.tick();

  expect(launched).toEqual(['.state/agent/agent.json']);
  expect(errors).toEqual([]);
  machines.stop();
});
