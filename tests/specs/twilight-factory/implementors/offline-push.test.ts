/**
 * A push that never reached the remote is not a refusal (#1536). Taken for one, the agent would restart and, after three tries, have its worktree reset.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentStep } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { PULL_REQUEST_STATE_FILE, pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

/** With the remote gone, DELIVER fails the tick and changes nothing. The next tick tries again with the agent's commits and try count as they were. */
test("An offline push in DELIVER keeps the agent's commits and its try count", async () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'main');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');
  writeFileSync(path.join(dir, 'tab.ts'), 'mine\n');
  git(dir, 'add', 'tab.ts');
  git(dir, 'commit', '-q', '-m', 'My change');
  const head = git(dir, 'rev-parse', 'HEAD');
  git(cwd, 'remote', 'set-url', 'origin', path.join(cwd, 'missing-remote'));
  const stateFile = path.join(dir, PULL_REQUEST_STATE_FILE);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  const state = JSON.stringify({ state: 'complete', tries: 3 });
  writeFileSync(stateFile, state);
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
  await expect(agentStep(target, { lastChange: undefined })).rejects.toThrow();
  expect(readFileSync(stateFile, 'utf8')).toBe(state);
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
  expect(launched).toEqual([]);
});
