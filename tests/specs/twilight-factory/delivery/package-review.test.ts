/**
 * A change to a `package.json` asks for the review of the people `package_reviewers` names, once, on the pull request
 * that makes it (#2717, #2774). CODEOWNERS did this before, but GitHub asked again on every train, split and fork pull
 * request that carried the change. tf now asks itself when it delivers an agent's commits, so trains never ask. Nothing
 * waits on the review.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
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
  PR_STATE,
  poll,
  runLoop,
  sentTo,
  worktree,
  writeState,
} from './delivery-loop.ts';

const REVIEWERS = '/pulls/40/requested_reviewers';

const withReviewers = (checkout: string) => appendFileSync(path.join(checkout, '.twilightfactory.toml'), 'package_reviewers = ["kevin"]\n');

/** An issue agent whose commits change a package's `package.json` opens its pull request and asks for the reviewers' review on it. */
test("An issue agent's pull request that changes a package.json asks the package reviewers for a review", async () => {
  const { checkout, fixture, branchPulls } = delivery({ issue: issueEntry() });
  withReviewers(checkout);
  const dir = worktree(checkout);
  const head = change(dir, 'packages/gh/package.json', '{"name":"gh"}\n', 'Add the gh package');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: head }]);
  await expect.poll(() => sentTo(loop.sent(), 'POST', REVIEWERS), poll).toEqual([{ reviewers: ['kevin'] }]);
}, 90_000);

/** A pull request whose commits touch no `package.json` asks nobody. */
test("An issue agent's pull request that changes no package.json asks nobody for a review", async () => {
  const { checkout, fixture, branchPulls } = delivery({ issue: issueEntry() });
  withReviewers(checkout);
  const dir = worktree(checkout);
  const head = change(dir, 'packages/gh/src/a.ts', 'a\n', 'Fix the thing');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: head }]);
  await moreTicks(loop.sent);
  expect(sentTo(loop.sent(), 'POST', REVIEWERS)).toEqual([]);
}, 90_000);

/** A pull request agent that changes the root `package.json` on its open pull request asks for the review there. */
test("A pull request agent's push that changes the root package.json asks the package reviewers for a review", async () => {
  const world = delivery();
  withReviewers(world.checkout);
  const dir = worktree(world.checkout);
  const pushed = change(dir, 'a.ts', 'a\n', 'Fix the thing');
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  world.openPulls([{ number: 40, ref: BRANCH, sha: pushed }]);
  change(dir, 'package.json', '{"name":"root"}\n', 'Add sqlite-vec');
  writeState(dir, PR_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(world.checkout, world.fixture.dir);
  await expect.poll(() => sentTo(loop.sent(), 'POST', REVIEWERS), poll).toEqual([{ reviewers: ['kevin'] }]);
}, 90_000);

/** CODEOWNERS no longer names a `package.json` owner, so GitHub asks nobody on a train that carries a package change (#2774). */
test('CODEOWNERS owns no package.json', () => {
  const file = new URL('../../../../.github/CODEOWNERS', import.meta.url);
  const text = (() => {
    try {
      return readFileSync(file, 'utf8');
    } catch {
      return '';
    }
  })();
  expect(text).not.toMatch(/package\.json/);
});
