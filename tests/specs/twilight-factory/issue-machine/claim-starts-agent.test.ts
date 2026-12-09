/** Adding claim to an issue starts its agent within seconds, not at the next once-a-minute tick (#1333). */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, fakeGitHub, repo } from '../implementors/fakes.ts';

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
 * The claim event itself reruns the issue's machine, so Kevin doesn't wait up to a minute after asking for an agent.
 */
test('An issue labeled claim gets its agent started without waiting for the next tick', async () => {
  const { cwd } = checkout();
  const source = events();
  const launched: string[] = [];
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
    onError: () => undefined,
  });
  source.emit('issues.opened', issue(12));
  await machines.tick();
  expect(launched).toEqual([]);
  source.emit('issues.labeled', { ...issue(12, ['claim']), label: 'claim' });
  await vi.waitFor(() => expect(launched).toEqual(['.state/agent/agent.json']), { timeout: 10_000, interval: 50 });
  machines.stop();
});
