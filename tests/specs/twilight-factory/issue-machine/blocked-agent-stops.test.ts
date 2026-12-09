/**
 * An issue that becomes blocked by an open issue, or iceboxed, while its agent runs has that agent stopped within one
 * tick, and its worktree and commits stay (#1829).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
 * Kevin blocks or iceboxes an issue to pause it, so a running agent must stop at once instead of finishing work he put
 * on hold. Keeping the worktree lets the agent pick up where it left off once nothing blocks it.
 */
test.each<[string, (emit: (type: string, data: unknown) => void) => void]>([
  ['blocked by an open issue', emit => emit('issues.edited', { ...issue(12, ['claim']), blockedBy: 1 })],
  ['labeled icebox', emit => emit('issues.labeled', { ...issue(12, ['claim', 'icebox']), label: 'icebox' })],
])("An issue's running agent stops within one tick once the issue is %s, and keeps its worktree and commits", async (_, change) => {
  const { cwd } = checkout();
  const source = events();
  const stopped: number[] = [];
  const errors: unknown[] = [];
  const machines = issueMachines({
    events: source as never,
    github: fakeGitHub().github,
    repo,
    cwd,
    launch: () => async (_worktree, stateFile, seen) => {
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      writeFileSync(stateFile, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
    },
    stop: number => {
      stopped.push(number);
    },
    onError: error => {
      errors.push(error);
    },
  });
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Work in progress');
  const head = git(dir, 'rev-parse', 'HEAD');

  change(source.emit);
  await machines.tick();

  expect(stopped).toEqual([12]);
  expect(JSON.parse(readFileSync(path.join(dir, '.state/agent/agent.json'), 'utf8')).state).toBe('stopped');
  await machines.tick();
  expect(existsSync(dir)).toBe(true);
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
  expect(errors).toEqual([]);
  machines.stop();
});
