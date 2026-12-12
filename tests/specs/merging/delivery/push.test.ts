/**
 * How tf pushes a pull request agent's commits when the remote branch moved, conflicts, or refuses the push (#1038,
 * #1040, #1042, #1271, #1534, #1536). No commit is lost and nobody else's work is force-pushed over. Driven through `tf
 * run` on pull request #40 from issue-12, against a bare origin and fixture GitHub, with the spec answering agent starts
 * as the Claude Code mod would (#2370).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { BRANCH, change, delivery, git, moreTicks, PR_STATE, poll, readState, remoteHead, runLoop, sentTo, worktree, writeState } from './delivery-loop.ts';

// The agent's first commit, pushed, with pull request #40 open on it.
const pushedOnce = (message = 'Keep a tab picked while the issue loads') => {
  const world = delivery();
  const dir = worktree(world.checkout);
  const pushed = change(dir, 'tab.ts', 'keep the tab\n', message);
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  world.openPulls([{ number: 40, ref: BRANCH, sha: pushed }]);
  return { ...world, dir };
};

// Someone else's commit on the remote branch, which the agent's worktree hasn't fetched.
const theirs = (checkout: string, origin: string, file: string, text: string) => {
  const other = path.join(path.dirname(checkout), 'other');
  git(path.dirname(checkout), 'clone', '-q', '-b', BRANCH, origin, other);
  change(other, file, text, 'Their change');
  git(other, 'push', '-q', 'origin', BRANCH);
  return git(other, 'rev-parse', 'HEAD');
};

const hook = (checkout: string, script: string) => {
  const file = path.join(checkout, '.git', 'hooks', 'pre-push');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
};

const subjects = (origin: string) => git(origin, 'log', '--format=%s', BRANCH);

/** An agent that amends a pushed commit diverges from its own remote branch. tf merges it in, so the new commit still lands (#1038). */
test.skip("A pull request agent's commits land after it rewrote a pushed commit", async () => {
  const { origin, checkout, fixture, dir } = pushedOnce();
  git(dir, 'commit', '-q', '--amend', '-m', 'Keep a tab picked while the detail loads');
  change(dir, 'fix.ts', 'the fix\n', 'Fix main');
  writeState(dir, PR_STATE, { state: 'complete', tries: 1 });
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => subjects(origin), poll).toContain('Fix main');
  expect(remoteHead(origin, BRANCH)).toBe(git(dir, 'rev-parse', 'HEAD'));
}, 90_000);

/** Someone else's push to the branch survives tf's delivery: tf merges it in and never force-pushes over it (#1038). */
test.skip("A pull request agent's delivery keeps commits others pushed to its branch", async () => {
  const { origin, checkout, fixture, dir } = pushedOnce();
  theirs(checkout, origin, 'other.ts', 'theirs\n');
  change(dir, 'fix.ts', 'the fix\n', 'Fix main');
  writeState(dir, PR_STATE, { state: 'complete', tries: 1 });
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => subjects(origin), poll).toContain('Fix main');
  expect(subjects(origin)).toContain('Their change');
}, 90_000);

// The agent's next commit edits the line someone else changed on the remote branch.
const conflicting = (tries: number) => {
  const world = pushedOnce('Keep a tab picked');
  const their = theirs(world.checkout, world.origin, 'tab.ts', 'theirs\n');
  change(world.dir, 'tab.ts', 'mine\n', 'My change');
  writeState(world.dir, PR_STATE, { state: 'complete', tries });
  return { ...world, their };
};

/**
 * A rejected push whose merge of the remote branch conflicted retried every tick, forever (#1040). tf aborts the merge,
 * so the worktree is clean, and starts the agent again to redo its work on top of the remote branch. Their commit stays
 * the remote branch's head.
 */
test.skip('A push whose merge of the remote branch conflicts starts the agent again on a clean worktree', async () => {
  const { origin, checkout, fixture, dir, their } = conflicting(1);
  const mine = git(dir, 'rev-parse', 'HEAD');
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(40), poll).toBe(1);
  // DELIVER set the try count back to not-started at 1, and the start counted the second try.
  expect(readState(dir, PR_STATE)).toMatchObject({ state: 'working', tries: 2 });
  expect(existsSync(path.join(git(dir, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD'))).toBe(false);
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(mine);
  expect(remoteHead(origin, BRANCH)).toBe(their);
}, 90_000);

/**
 * An agent that couldn't resolve a conflict was restarted with no cap (#1042). After three tries tf resets the worktree
 * to the remote branch, dropping the commits that keep conflicting, and starts the agent from there. Nothing is posted.
 */
test.skip('After three tries on a conflicting push, tf resets the worktree to the remote branch and starts the agent again', async () => {
  const { origin, checkout, fixture, dir, their } = conflicting(3);
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(40), poll).toBe(1);
  expect(readState(dir, PR_STATE)).toMatchObject({ state: 'working', tries: 4 });
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(their);
  expect(remoteHead(origin, BRANCH)).toBe(their);
  expect(sentTo(loop.sent(), 'POST', '/issues/40/comments')).toEqual([]);
}, 90_000);

/**
 * At six tries tf resets the worktree and gives up on the agent, without a comment or a label. A stuck agent ends
 * quietly instead of pinging Kevin (#1042, #1463).
 */
test.skip('After six tries on a conflicting push, tf resets the worktree and stops starting the agent, without asking Kevin', async () => {
  const { origin, checkout, fixture, dir, their } = conflicting(6);
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => readState(dir, PR_STATE), poll).toEqual({ state: 'complete', tries: 6, finished: true });
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(their);
  expect(remoteHead(origin, BRANCH)).toBe(their);
  await moreTicks(loop.sent);
  expect(loop.starts(40)).toBe(0);
  expect(sentTo(loop.sent(), 'POST', '/issues/40/comments')).toEqual([]);
  expect(sentTo(loop.sent(), 'POST', '/issues/40/labels')).toEqual([]);
}, 90_000);

/**
 * A push refused for any reason but a conflict, such as a pre-push hook, failed on every tick and never told the agent
 * (#1271). tf now starts the agent again, and its task carries the hook's output so it can fix what was rejected.
 */
test.skip("A refused push starts the agent again with the refusal's reason in its task", async () => {
  const { checkout, fixture, dir } = pushedOnce();
  change(dir, 'tab.ts', 'mine\n', 'My change');
  hook(checkout, 'echo "lint: tab.ts is unformatted" >&2\nexit 1');
  writeState(dir, PR_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(40), poll).toBe(1);
  expect(readState(dir, PR_STATE)).toMatchObject({ state: 'working', tries: 2 });
  expect(await loop.prompt(40)).toContain('lint: tab.ts is unformatted');
}, 90_000);

/**
 * tf's push was refused on a stale expected remote value, though origin already held the commit it pushed (#1534). The
 * agent tf started found nothing to do. Now that push counts as delivered and starts no agent.
 */
test.skip('A refused push whose commit already landed is delivered and starts no agent', async () => {
  const { origin, checkout, fixture, dir } = pushedOnce();
  const head = change(dir, 'tab.ts', 'mine\n', 'My change');
  // Another push of the same commit lands first, so this one's expected remote value is stale.
  hook(
    checkout,
    `git push -q --no-verify origin HEAD:refs/heads/${BRANCH} >/dev/null 2>&1\necho "cannot lock ref: is at the commit but expected an older one" >&2\nexit 1`,
  );
  writeState(dir, PR_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => existsSync(path.join(dir, PR_STATE)), poll).toBe(false);
  expect(remoteHead(origin, BRANCH)).toBe(head);
  await moreTicks(loop.sent);
  expect(loop.starts(40)).toBe(0);
}, 90_000);

/**
 * A push that never reached the remote is not a refusal (#1536). Taken for one, the agent would start again and, after
 * three tries, have its worktree reset. tf fails the tick instead and changes nothing.
 */
test.skip("An offline push keeps the agent's commits and its try count", async () => {
  const { origin, checkout, fixture, dir } = pushedOnce();
  const head = change(dir, 'tab.ts', 'mine\n', 'My change');
  // Gone, but at the same URL, so tf still reads its repo from the remote.
  renameSync(origin, `${origin}.gone`);
  writeState(dir, PR_STATE, { state: 'complete', tries: 3 });
  const state = readFileSync(path.join(dir, PR_STATE), 'utf8');
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  // DELIVER reads whether the pull request merged before it pushes.
  await expect.poll(() => sentTo(loop.sent(), 'GET', '/pulls/40').length, poll).toBeGreaterThan(0);
  await moreTicks(loop.sent, 3);
  expect(readFileSync(path.join(dir, PR_STATE), 'utf8')).toBe(state);
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
  expect(loop.starts(40)).toBe(0);
}, 90_000);
