/**
 * An issue whose agent named its blocker starts its agent within a tick of that blocker closing, even when the loop
 * restarts around the close. #2144 and #2155 waited 30 minutes after #2123 closed 10 seconds before a restart: the
 * restarted loop read them as blocked, and nothing on them changed to say otherwise (#2235).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { writeSetting } from '../../../../packages/twilight-factory/src/settings.ts';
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

// #7 is iceboxed so auto-pickup starts no agent on it.
const issue = (number: number, blockedBy: number, state = 'open') => ({
  number,
  title: `Issue ${number}`,
  body: '',
  state,
  labels: number === 7 ? ['icebox'] : [],
  author: 'kevin',
  url: `https://github.com/${repo}/issues/${number}`,
  blockedBy,
});

/**
 * What the old loop left: #12's agent ended blocked, named #7 in blocked-by.md, and waits. The restarted loop's first
 * read still has #7 open and #12 blocked by it. Then #7 closes, and nothing more arrives about #12 itself.
 */
test('An issue whose named blocker closes while the loop restarts starts its agent within one tick', async () => {
  const { cwd } = checkout();
  await writeSetting(cwd, 'auto-pickup', true);
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', '--no-track', dir, '-b', 'issue-12', 'origin/main');
  mkdirSync(path.join(dir, '.state', 'agent'), { recursive: true });
  writeFileSync(path.join(dir, '.state', '.gitignore'), '*\n');
  writeFileSync(path.join(dir, '.state/agent/agent.json'), JSON.stringify({ state: 'not-started', tries: 1 }));
  writeFileSync(path.join(dir, '.state/agent/blocked-by.md'), '#7\n');

  const source = events();
  const launched: number[] = [];
  const machines = issueMachines({
    events: source as never,
    github: fakeGitHub().github,
    repo,
    cwd,
    launch: number => async () => {
      launched.push(number);
    },
    onError: () => undefined,
  });
  source.emit('issues.opened', issue(7, 0));
  source.emit('issues.opened', issue(12, 1));
  await machines.tick();
  expect(launched).toEqual([]);
  source.emit('issues.closed', issue(7, 0, 'closed'));
  await machines.tick();
  machines.stop();
  expect(launched).toEqual([12]);
});
