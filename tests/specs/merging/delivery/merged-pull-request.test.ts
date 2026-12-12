/**
 * A push to a merged pull request's branch leaves it merged at its old head, so nobody would read those commits (#1806).
 * An agent's commits after the merge go to a pull request of their own into main instead (#1836, #1883, #1886, #1894).
 * tf learns of the merge from its local store of pull requests, not from GitHub (#3388). Driven through `tf run` against a bare origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import {
  BRANCH,
  change,
  delivery,
  git,
  moreTicks,
  PR_STATE,
  poll,
  readState,
  remoteHead,
  runLoop,
  sentTo,
  storePull,
  worktree,
  writeState,
} from './delivery-loop.ts';

// Pull request #40 from issue-12 merged at its pushed head; the agent's worktree holds one more commit. Only tf's store
// says it merged: GitHub's recent list is empty, so a tick that read it would never learn of the merge (#3388).
const merged = (state: object) => {
  const world = delivery();
  const dir = worktree(world.checkout);
  const mergedHead = change(dir, 'fix.txt', 'fix\n', 'Fix the thing');
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  storePull(world.checkout, { sha: mergedHead, state: 'merged' });
  world.fixture.write('pulls/40.json', {
    number: 40,
    node_id: 'PR_40',
    draft: false,
    merged_at: '2026-12-01T00:00:00Z',
    head: { ref: BRANCH, sha: mergedHead },
  });
  const head = change(dir, 'after.txt', 'after\n', 'Edit after the merge');
  writeState(dir, PR_STATE, state);
  return { ...world, dir, mergedHead, head };
};

const followUps = (loop: Awaited<ReturnType<typeof runLoop>>) => sentTo(loop.sent(), 'POST', '/pulls');

/**
 * An agent that finished on its own after its pull request merged has its commits go to a new pull request into main,
 * named after the merged one and linking the issue. The merged branch is not pushed to (#1883, #1894).
 */
test.skip('An agent that finished after its pull request merged has its commits go to a new pull request into main', async () => {
  const { origin, checkout, fixture, mergedHead, head } = merged({ state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => followUps(loop).length, poll).toBe(1);
  const [pull] = followUps(loop);
  expect(pull).toMatchObject({ base: 'main', title: 'Follow up #40' });
  expect(pull?.head).not.toBe(BRANCH);
  expect(String(pull?.body)).toContain('Edit after the merge');
  expect(String(pull?.body)).toContain('Refs #12');
  expect(remoteHead(origin, String(pull?.head))).toBe(head);
  expect(remoteHead(origin, BRANCH)).toBe(mergedHead);
  await moreTicks(loop.sent);
  expect(followUps(loop)).toHaveLength(1);
}, 90_000);

/**
 * A pull request that merged while its agent works has the agent stopped on the next tick, so it does no more work on a
 * merged branch (#1836). Its commits are kept and go to a new pull request into main (#1886). The closed pull request
 * comes from tf's local store of pull requests, with no GitHub read of pull requests by branch, so a merge made while tf
 * was down counts too (#1859, #3388).
 */
test.skip('A pull request that merged while its agent works has the agent stopped and its commits sent to a new pull request', async () => {
  const { origin, checkout, fixture, dir, mergedHead, head } = merged({ state: 'working', tries: 1, pid: process.pid });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => readState(dir, PR_STATE)?.state, poll).toBe('stopped');
  expect(loop.output()).toMatch(/^agent: stop \{"name":"pr #40"\}$/m);
  expect(git(checkout, 'rev-parse', 'refs/tf/undelivered/issue-12')).toBe(head);
  await expect.poll(() => followUps(loop).length, poll).toBe(1);
  expect(followUps(loop)[0]).toMatchObject({ base: 'main', title: 'Follow up #40' });
  expect(remoteHead(origin, BRANCH)).toBe(mergedHead);
  expect(loop.sent().filter(({ url }) => url.includes('head='))).toEqual([]);
}, 90_000);
