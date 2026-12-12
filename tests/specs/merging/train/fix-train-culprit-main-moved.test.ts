/**
 * A fix train of one pull request whose run failed names that pull request the culprit, even when main moves before
 * tf's next tick (#2231). Before, the fix train behind main was rebuilt and tested again, so the culprit got no agent
 * and its failed run was retried, against #1961. Driven through `tf run` against a local origin and fixture GitHub
 * (#2370).
 */
import { expect, test } from 'vitest';
import { branchHead, buildBranch, contains, feeder, github, landOnMain, repo, repos, runLoop, trainRun } from './train-loop.ts';

// `split-40-b`, a half of failed train #40, built from main with #12, its pull request #41 and its run 900 failed;
// then main moved on by one commit.
const failedBehindMain = () => {
  const setup = repos([12]);
  const failed = buildBranch(setup.author, 'split-40-b', [12], setup.heads);
  const fixture = github([feeder(12, setup.heads[12] ?? ''), { number: 41, ref: 'split-40-b', sha: failed, autoMerge: true }]);
  fixture.runs(failed, trainRun(900, failed, 'failure'));
  const main = landOnMain(setup.author);
  fixture.mainHead(main);
  return { ...setup, failed, fixture, main };
};

/**
 * Seen 2026-12-09: #2193 failed alone at 17:00:40 and main moved at 17:00:51. tf must leave the fix train at the head
 * that failed, since testing it again on the newer main would retry a failed run.
 */
test.skip('Under merge = train, a failed one-member fix train behind main is not rebuilt before its culprit is answered', async () => {
  const { origin, checkout, failed, fixture } = failedBehindMain();
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
  expect(branchHead(origin, 'split-40-b')).toBe(failed);
}, 90_000);

/** The same fix train names #12 the culprit with its failed run, so the pull request's agent starts with it. */
test.skip("Under merge = train, a failed one-member fix train behind main starts its pull request's agent with the failed run", async () => {
  const { checkout, fixture } = failedBehindMain();
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(12), { timeout: 30_000 }).toBe(1);
  expect(await loop.prompt(12)).toContain(`https://github.com/${repo}/actions/runs/900`);
}, 90_000);

/**
 * Once its agent answered the failed run with a comment and no push, as when only flaky specs failed, main having moved
 * frees the culprit: the fix train is rebuilt on the newer main, as a held culprit rides again (#1992).
 */
test.skip('Under merge = train, a failed one-member fix train behind main is rebuilt once its agent answered the run', async () => {
  const { origin, checkout, heads, fixture, main } = failedBehindMain();
  fixture.tfComment(12, '2026-12-02T00:20:00Z');
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => contains(origin, main, 'refs/heads/split-40-b') || contains(origin, main, 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
  expect(contains(origin, heads[12] ?? '', 'refs/heads/split-40-b') || contains(origin, heads[12] ?? '', 'refs/heads/train')).toBe(true);
}, 90_000);
