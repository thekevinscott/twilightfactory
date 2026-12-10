/**
 * An issue labeled icebox seconds after it is filed never starts an agent, even with auto-pickup on (#2240). #2222 was
 * labeled icebox 27 seconds after it opened, and tf started its agent and stopped it in the same second.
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

const issue = (number: number, labels: string[] = []) => ({
  number,
  title: `Issue ${number}`,
  body: '',
  state: 'open',
  labels,
  author: 'kevin',
  url: `https://github.com/${repo}/issues/${number}`,
});

type Machines = ReturnType<typeof issueMachines>;
type Emit = ReturnType<typeof events>['emit'];
// Runs when tf reads the issue's comments, its first read once it has decided to start the agent.
interface Starting {
  onStart: () => void;
}
const iceboxed = (emit: Emit) => emit('issues.labeled', { ...issue(2222, ['icebox']), label: 'icebox' });

/**
 * Each case delivers the opened event, then the icebox label, with the loop's tick landing around them. The label
 * arrives in the same poll, 10 seconds later before the next tick (the sleep stands in: nothing between them runs on
 * the clock), while a tick is running, or while tf is starting the agent. In each, the agent must never be launched.
 */
test.each<[string, (emit: Emit, machines: Machines, starting: Starting) => Promise<void>]>([
  [
    'in the same poll',
    async emit => {
      emit('issues.opened', issue(2222));
      iceboxed(emit);
    },
  ],
  [
    '10 seconds later, before the next tick',
    async emit => {
      emit('issues.opened', issue(2222));
      await sleep(500);
      iceboxed(emit);
    },
  ],
  [
    'in the same poll, as the tick starts',
    async (emit, machines) => {
      emit('issues.opened', issue(2222));
      const ticking = machines.tick();
      iceboxed(emit);
      await ticking;
    },
  ],
  [
    'as the tick starts, a poll after the opened event',
    async (emit, machines) => {
      emit('issues.opened', issue(2222));
      await sleep(500);
      const ticking = machines.tick();
      iceboxed(emit);
      await ticking;
    },
  ],
  [
    'while tf is starting its agent',
    async (emit, machines, starting) => {
      starting.onStart = () => iceboxed(emit);
      emit('issues.opened', issue(2222));
      await sleep(500);
      await machines.tick();
    },
  ],
])('An issue labeled icebox %s gets no agent with auto-pickup on', async (_, deliver) => {
  const { cwd } = checkout();
  await writeSetting(cwd, 'auto-pickup', true);
  const source = events();
  const launched: number[] = [];
  const errors: unknown[] = [];
  const starting: Starting = { onStart: () => undefined };
  const { github } = fakeGitHub(({ url }) => {
    if (url.includes('/issues/2222/comments')) {
      starting.onStart();
      return [];
    }
    return {};
  });
  const machines = issueMachines({
    events: source as never,
    github,
    repo,
    cwd,
    launch: number => async (_worktree, stateFile, seen) => {
      launched.push(number);
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      writeFileSync(stateFile, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
    },
    onError: error => {
      errors.push(error);
    },
  });
  await deliver(source.emit, machines, starting);
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual([]);
  expect(errors).toEqual([]);
  machines.stop();
});
