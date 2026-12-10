/**
 * A closed issue's cleanup when the merged-worktree sweep got there first (#2242). The sweep removed `.worktrees/issue-N` and the issue's cleanup then failed on `git worktree remove`, logging an error for work already done.
 */
import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import { git } from './fakes.ts';
import { setup } from './issue-fakes.ts';

/** With the worktree already gone, CLEANUP still finishes without an error and deletes the issue's local branch (#2242). */
test('CLEANUP of an issue whose worktree the sweep already removed throws nothing and deletes its branch', async () => {
  const { cwd, dir, actions } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  git(cwd, 'worktree', 'remove', '--force', dir);
  await expect(actions.CLEANUP()).resolves.toBeUndefined();
  expect(existsSync(dir)).toBe(false);
  expect(git(cwd, 'branch', '--list', 'issue-12')).toBe('');
});
