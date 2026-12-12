/**
 * A branch with no diff from main fixes nothing, so its pull request must not close the issue when it merges (#1436).
 * PR #1367 nearly closed an issue unfixed that way. Driven through `tf run` against a bare origin and fixture GitHub
 * (#2370).
 */
import { expect, test } from 'vitest';
import type { Sent } from '../train/train-loop.ts';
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
  remoteHead,
  runLoop,
  sentTo,
  worktree,
  writeState,
} from './delivery-loop.ts';

// Every pull request body tf wrote, whether it opened the pull request or rewrote one, and any close of the issue.
const bodies = (sent: Sent[]) => [...created(sent).map(({ body }) => body), ...sentTo(sent, 'PATCH', '/pulls/40').map(({ body }) => String(body))];

const closesIssue = (sent: Sent[]) =>
  bodies(sent).some(body => /\bFixes #12\b/.test(body)) || sentTo(sent, 'PATCH', '/issues/12').some(({ state }) => state === 'closed');

// The agent's work, pushed and in an open pull request, then undone by a later commit.
const emptied = (dir: string) => {
  change(dir, 'a.txt', 'a\n', 'Fix the thing', 'The thing now returns early on empty input.');
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  const pushed = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'revert', '--no-edit', 'HEAD');
  return pushed;
};

/** An agent that finds nothing to change may still commit an empty note. That branch must not get a pull request saying `Fixes #12`. */
test.skip('An issue agent whose branch has no diff from main opens a pull request that leaves the issue open', async () => {
  const { checkout, fixture, branchPulls } = delivery({ issue: issueEntry() });
  const dir = worktree(checkout);
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Note that nothing needed fixing');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: git(dir, 'rev-parse', 'HEAD') }]);
  expect(created(loop.sent())[0]?.body).toContain('Refs #12');
  expect(closesIssue(loop.sent())).toBe(false);
}, 90_000);

/** An agent can revert its own pushed work. Once the branch is empty again, the open pull request's body loses its `Fixes` line. */
test.skip("An issue agent that empties its branch has `Fixes` dropped from its open pull request's body", async () => {
  const { origin, checkout, fixture, branchPulls } = delivery({ issue: issueEntry() });
  const dir = worktree(checkout);
  branchPulls([{ sha: emptied(dir) }]);
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => sentTo(loop.sent(), 'PATCH', '/pulls/40').length, poll).toBeGreaterThan(0);
  expect(remoteHead(origin, BRANCH)).toBe(git(dir, 'rev-parse', 'HEAD'));
  expect(sentTo(loop.sent(), 'PATCH', '/pulls/40')[0]?.body).toContain('Refs #12');
  expect(closesIssue(loop.sent())).toBe(false);
}, 90_000);

/** The same holds when the pull request's own agent empties the branch, since it also rewrites the body of an issue's pull request. */
test.skip("A pull request agent that empties an issue's branch has `Fixes` dropped from the body", async () => {
  const { origin, checkout, fixture, openPulls } = delivery();
  const dir = worktree(checkout);
  const pushed = emptied(dir);
  openPulls([{ number: 40, ref: BRANCH, sha: pushed }]);
  writeState(dir, PR_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => sentTo(loop.sent(), 'PATCH', '/pulls/40').length, poll).toBeGreaterThan(0);
  expect(remoteHead(origin, BRANCH)).toBe(git(dir, 'rev-parse', 'HEAD'));
  expect(sentTo(loop.sent(), 'PATCH', '/pulls/40')[0]?.body).toContain('Refs #12');
  await moreTicks(loop.sent, 2);
  expect(closesIssue(loop.sent())).toBe(false);
}, 90_000);
