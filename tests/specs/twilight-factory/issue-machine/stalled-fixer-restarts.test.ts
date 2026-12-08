import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, fakeGitHub, repo } from '../implementors/fakes.ts';

// #1681: main failed for 6.5 hours with its red issue open and no agent on it. While main fails, an agent works on the
// red issue: when none has for a few minutes, tf starts one and says it had to.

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

const issue = (number: number, labels: string[]) =>
  ({ number, title: `Issue ${number}`, body: '', state: 'open', labels, author: 'kevin', url: `https://github.com/${repo}/issues/${number}` });

const TEN_MINUTES_AGO = (Date.now() - 10 * 60 * 1000) / 1000;

test('A red issue whose agent stopped and sat for minutes gets its agent started again, with a notice', async () => {
  const { cwd } = checkout();
  const source = events();
  const { github } = fakeGitHub(({ method, url }) => (method === 'GET' || url.endsWith('/labels') ? [] : {}));
  const launched: number[] = [];
  const notices: string[] = [];
  const errors: unknown[] = [];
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
    onNotice: text => { notices.push(text); },
    onError: error => { errors.push(error); },
  });
  source.emit('issues.opened', issue(30, ['red', 'claim']));
  source.emit('issues.opened', issue(31, ['claim']));
  await machines.tick();
  expect(launched.sort()).toEqual([30, 31]);

  // Both agents stop in a way that leaves nothing to restart them: tf gave up on them.
  for (const number of [30, 31]) {
    const agentFile = path.join(cwd, '.worktrees', `issue-${number}`, '.state/agent/agent.json');
    const { pid: _, ...state } = JSON.parse(readFileSync(agentFile, 'utf8'));
    writeFileSync(agentFile, JSON.stringify({ ...state, state: 'complete', finished: true }));
    utimesSync(agentFile, TEN_MINUTES_AGO, TEN_MINUTES_AGO);
  }
  await machines.tick();
  await machines.tick();

  expect(launched.sort()).toEqual([30, 30, 31]);
  expect(notices).toEqual([expect.stringMatching(/^started an agent on #30: none had worked on it for \d+ minutes$/)]);
  expect(errors).toEqual([]);
  machines.stop();
});
