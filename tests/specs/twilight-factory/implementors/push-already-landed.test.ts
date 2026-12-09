/**
 * tf's push of issue-1504 was refused on a stale expected remote value, though origin already held the commit it pushed (#1534). The agent tf started for it found nothing to do.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentStep } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { PULL_REQUEST_STATE_FILE, pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

const landedThenRefused = () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'main');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');
  writeFileSync(path.join(dir, 'tab.ts'), 'mine\n');
  git(dir, 'add', 'tab.ts');
  git(dir, 'commit', '-q', '-m', 'My change');
  // Another push of the same commit lands first, so this one's expected remote value is stale.
  const hook = path.join(cwd, '.git', 'hooks', 'pre-push');
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(
    hook,
    '#!/bin/sh\ngit push -q --no-verify origin HEAD:refs/heads/issue-12 >/dev/null 2>&1\necho "cannot lock ref: is at the commit but expected an older one" >&2\nexit 1\n',
  );
  chmodSync(hook, 0o755);
  const stateFile = path.join(dir, PULL_REQUEST_STATE_FILE);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1 }));
  return { cwd, dir, stateFile };
};

/** When origin already has the commit, tf counts the push as delivered despite the refusal, so no agent is started for work that is done. */
test('A refused push whose commit already landed is delivered and starts no agent', async () => {
  const { cwd, dir, stateFile } = landedThenRefused();
  const launched: string[] = [];
  const target = pullRequestAgent({
    github: fakeGitHub().github,
    repo,
    cwd,
    pr,
    launch: async worktree => {
      launched.push(worktree);
    },
  });
  expect(await agentStep(target, { lastChange: undefined })).toBe('DELIVER');
  expect(git(dir, 'ls-remote', 'origin', 'refs/heads/issue-12').split(/\s/)[0]).toBe(git(dir, 'rev-parse', 'HEAD'));
  expect(existsSync(stateFile)).toBe(false);
  await agentStep(target, { lastChange: undefined });
  expect(launched).toEqual([]);
});
