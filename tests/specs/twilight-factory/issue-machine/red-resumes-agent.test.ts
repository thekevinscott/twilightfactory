import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, fakeGitHub, repo } from '../implementors/fakes.ts';

// #1687: the agent on a red issue is the fixer, which tf resumes with its context. Its start carries the issue's
// labels, so tf can ask the mod to resume it.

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

const issue = (number: number, labels: string[]) => ({
  number,
  title: `Issue ${number}`,
  body: '',
  state: 'open',
  labels,
  author: 'kevin',
  url: `https://github.com/${repo}/issues/${number}`,
});

test("A red issue's agent start carries its labels", async () => {
  const { cwd } = checkout();
  const source = events();
  const launched: unknown[] = [];
  const machines = issueMachines({
    events: source as never,
    github: fakeGitHub().github,
    repo,
    cwd,
    launch:
      (...args: unknown[]) =>
      async (_worktree, stateFile, seen) => {
        launched.push(args[1]);
        const state = JSON.parse(readFileSync(stateFile, 'utf8'));
        writeFileSync(stateFile, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
      },
    onError: () => undefined,
  });
  source.emit('issues.opened', issue(12, ['red', 'claim']));
  await machines.tick();
  await vi.waitFor(() => expect(launched).toHaveLength(1), { timeout: 10_000, interval: 50 });
  expect(launched[0]).toEqual(expect.arrayContaining(['red']));
  machines.stop();
});
