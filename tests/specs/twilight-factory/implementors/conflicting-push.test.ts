import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentStep } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { PULL_REQUEST_STATE_FILE, pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

// #1040: a rejected push whose merge of the remote branch conflicts retried every tick, forever. tf restarts the agent to resolve it.

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

const commitFile = (dir: string, file: string, text: string, message: string) => {
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', message);
};

const conflicting = () => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'main');
  git(dir, 'config', 'user.name', 'tf');
  git(dir, 'config', 'user.email', 'tf@example.com');
  commitFile(dir, 'tab.ts', 'keep the tab\n', 'Keep a tab picked');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');
  const other = path.join(cwd, 'other');
  git(cwd, 'clone', '-q', '-b', 'issue-12', origin, other);
  commitFile(other, 'tab.ts', 'theirs\n', 'Their change');
  git(other, 'push', '-q', 'origin', 'issue-12');
  commitFile(dir, 'tab.ts', 'mine\n', 'My change');
  const stateFile = path.join(dir, PULL_REQUEST_STATE_FILE);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1 }));
  return { cwd, dir, stateFile };
};

test('A push whose merge of the remote branch conflicts restarts the agent on a clean worktree', async () => {
  const { cwd, dir, stateFile } = conflicting();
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
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({ state: 'not-started', tries: 1 });
  expect(existsSync(path.join(git(dir, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD'))).toBe(false);
  expect(await agentStep(target, { lastChange: undefined })).toBe('START_AGENT');
  expect(launched).toEqual([dir]);
});
