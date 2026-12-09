/**
 * An orchestrator files an issue, then links its blocker a second later. tf starts an agent only on a tick, so a
 * blocked-by link that lands between the opened event and the tick reaches the machine before any start (#1813).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { writeSetting } from '../../../../packages/twilight-factory/src/settings.ts';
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

const issue = (number: number, blockedBy = 0) => ({
  number,
  title: `Issue ${number}`,
  body: '',
  state: 'open',
  labels: [],
  author: 'kevin',
  url: `https://github.com/${repo}/issues/${number}`,
  blockedBy,
});

/**
 * tf used to start an agent as soon as the opened event arrived, so a blocker linked seconds later came too late. With
 * auto-pickup on, the issue must still get no agent.
 */
test('An issue whose blocked-by link lands one tick before auto-pickup would start it gets no agent', async () => {
  const { cwd } = checkout();
  await writeSetting(cwd, 'auto-pickup', true);
  const source = events();
  const launched: number[] = [];
  const machines = issueMachines({
    events: source as never,
    github: fakeGitHub().github,
    repo,
    cwd,
    launch: number => async (_worktree, stateFile, seen) => {
      launched.push(number);
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      writeFileSync(stateFile, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
    },
    onError: () => undefined,
  });
  source.emit('issues.opened', issue(1809));
  // The opened event's own run settles before the link's poll arrives.
  await sleep(500);
  source.emit('issues.edited', issue(1809, 1));
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual([]);
  machines.stop();
});
