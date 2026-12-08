import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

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

export const issue = (number: number, labels: string[] = [], state = 'open') => ({
  number,
  title: `Issue ${number}`,
  body: '',
  state,
  labels,
  author: 'kevin',
  url: `https://github.com/${repo}/issues/${number}`,
});

export const setup = (answer?: (request: Request) => unknown, onLaunch?: () => void) => {
  const { cwd } = checkout();
  const github = fakeGitHub(answer);
  const source = events();
  const launched: string[] = [];
  const errors: unknown[] = [];
  const machines = issueMachines({
    events: source as never,
    github: github.github,
    repo,
    cwd,
    // As requestAgent does once the mod answers: resolves when the state file says working.
    launch: () => async (worktree, stateFile, seen) => {
      launched.push(path.relative(worktree, stateFile));
      onLaunch?.();
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      writeFileSync(stateFile, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
    },
    onError: error => {
      errors.push(error);
    },
  });
  const dir = (number: number) => path.join(cwd, '.worktrees', `issue-${number}`);
  const writes = () => github.requests.filter(({ method }) => method !== 'GET').map(({ method, url }) => `${method} ${new URL(url).pathname}`);
  return { cwd, github, source, machines, launched, errors, dir, writes };
};
