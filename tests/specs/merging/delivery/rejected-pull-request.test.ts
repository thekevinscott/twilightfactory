/**
 * Kevin closing an issue's pull request unmerged rejects its commits: tf never pushes them into another pull request
 * (#1103). With the issue still open, the agent gets a fresh try from main (#1115), and commits it made after the
 * rejected ones are kept (#1518). Driven through `tf run` against a bare origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import {
  BRANCH,
  change,
  created,
  delivery,
  git,
  ISSUE_STATE,
  issueEntry,
  poll,
  readState,
  remoteHead,
  runLoop,
  worktree,
  writeState,
} from './delivery-loop.ts';

const subjects = (dir: string) => git(dir, 'log', '--format=%s', 'origin/main..HEAD').split('\n').filter(Boolean);

// The agent's commit, pushed, in pull request #40, which Kevin closed unmerged.
const rejected = () => {
  const world = delivery({ issue: issueEntry() });
  const dir = worktree(world.checkout);
  const head = change(dir, 'fix.txt', 'wrong\n', 'Fix the thing the wrong way');
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  world.branchPulls([{ sha: head, state: 'closed' }]);
  return { ...world, dir, head };
};

/**
 * Rejected commits don't count as delivered, so tf resets the branch to origin/main, deletes the rejected remote branch
 * and starts the agent again, opening no pull request from those commits. After the reset, the agent's new commits are
 * new work and open a new pull request.
 */
test.skip('A branch whose pull request closed unmerged is reset to main and its agent starts again, and its new commits open a new pull request', async () => {
  const { origin, checkout, fixture, dir } = rejected();
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(12), poll).toBe(1);
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(dir, 'rev-parse', 'origin/main'));
  expect(remoteHead(origin, BRANCH)).toBe('');
  expect(created(loop.sent())).toEqual([]);
  const head = change(dir, 'fix.txt', 'right\n', 'Fix the thing another way');
  writeState(dir, ISSUE_STATE, { ...readState(dir, ISSUE_STATE), state: 'complete' });
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  expect(remoteHead(origin, BRANCH)).toBe(head);
  expect(created(loop.sent())[0]).toMatchObject({ headRefName: BRANCH, baseRefName: 'main' });
}, 90_000);

/** Resetting a rejected branch used to drop every commit on it, including new work never pushed. Only the rejected commits leave (#1518). */
test.skip("A branch whose pull request closed keeps the agent's undelivered commits through the reset and the next start", async () => {
  const { origin, checkout, fixture, dir } = rejected();
  git(dir, 'push', '-q', 'origin', '--delete', BRANCH);
  git(dir, 'fetch', '-q', '--prune', 'origin');
  change(dir, 'other.txt', 'right\n', 'Fix the thing the right way');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 3 });
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(12), poll).toBe(1);
  expect(subjects(dir)).toEqual(['Fix the thing the right way']);
  expect(remoteHead(origin, BRANCH)).toBe('');
  expect(created(loop.sent())).toEqual([]);
}, 90_000);
