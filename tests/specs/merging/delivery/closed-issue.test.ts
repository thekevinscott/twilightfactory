/**
 * A closed issue's agent delivers nothing (#1497): its commits are never pushed and no pull request opens. tf stops an
 * agent still working on it and removes the worktree and branch, so `.worktrees/` doesn't fill with finished work.
 * Driven through `tf run` against a bare origin and fixture GitHub (#2370).
 */
import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  BRANCH,
  change,
  created,
  delivery,
  git,
  ISSUE_STATE,
  issueEntry,
  moreTicks,
  poll,
  readState,
  remoteHead,
  runLoop,
  worktree,
  writeState,
} from './delivery-loop.ts';

/** A finished agent's commits on an issue that closed before tf delivered them stay off the origin, and no pull request opens. */
test.skip("A closed issue's finished agent has its commits left undelivered and its worktree removed", async () => {
  const { origin, checkout, fixture } = delivery({ issue: issueEntry({ state: 'closed' }) });
  const dir = worktree(checkout);
  change(dir, 'fix.txt', 'fix\n', 'Fix the thing');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => existsSync(dir), poll).toBe(false);
  // tf deletes the branch just after it removes the worktree, so the directory can go a moment before the branch.
  await expect.poll(() => git(checkout, 'branch', '--list', BRANCH), poll).toBe('');
  await moreTicks(loop.sent, 2);
  expect(remoteHead(origin, BRANCH)).toBe('');
  expect(created(loop.sent())).toEqual([]);
}, 90_000);

/** tf asks the mod to stop the agent and marks its state file stopped, so no tick starts it again; then the worktree goes. */
test.skip("A closed issue's working agent is stopped, delivers nothing, and its worktree is removed", async () => {
  const { origin, checkout, fixture } = delivery({ issue: issueEntry({ state: 'closed' }) });
  const dir = worktree(checkout);
  change(dir, 'fix.txt', 'fix\n', 'Fix the thing');
  writeState(dir, ISSUE_STATE, { state: 'working', tries: 1, pid: process.pid });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => readState(dir, ISSUE_STATE)?.state ?? (existsSync(dir) ? 'working' : 'removed'), poll).not.toBe('working');
  expect(loop.output()).toMatch(/^agent: stop \{"name":"issue #12"\}$/m);
  await expect.poll(() => existsSync(dir), poll).toBe(false);
  await moreTicks(loop.sent, 2);
  expect(remoteHead(origin, BRANCH)).toBe('');
  expect(created(loop.sent())).toEqual([]);
  expect(loop.starts(12)).toBe(0);
}, 90_000);
