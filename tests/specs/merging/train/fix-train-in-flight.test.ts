/**
 * When a failed train splits into several fix trains, each one that lands moves main and leaves the others behind it.
 * A fix train whose run is still in progress keeps that run: tf does not rebuild it until the run ends, so splitting n
 * pull requests costs about n runs rather than n squared (#2320). Once its run passes it lands as it is, though behind
 * main: main moving alone rebuilds nothing (#2462). Driven through `tf run` against a local origin and fixture GitHub
 * (#2370).
 */
import { describe, expect, test } from 'vitest';
import { branchHead, buildBranch, feeder, github, landOnMain, repos, runLoop, trainRun } from './train-loop.ts';

// split-40-a, a half of failed train #40 with #12 and #15, open as pull request #41 with one run on its head, then
// main moves under it, as when another fix train lands.
const leftBehind = (status: 'in_progress' | 'completed') => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = buildBranch(author, 'split-40-a', [12, 15], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 41, ref: 'split-40-a', sha: fixTrain, autoMerge: true }]);
  fixture.runs(fixTrain, trainRun(9, fixTrain, status === 'completed' ? 'success' : null, status));
  landOnMain(author);
  return { origin, checkout, fixTrain, fixture };
};

/** A fix train left behind main by another one landing, while its own run is in progress and after it ends (#2320). */
describe.skip('Under merge = train, a fix train left behind main by another landing', () => {
  /**
   * Rebuilding it would force-push its branch and cancel its run, so every landing threw away the runs of every other
   * fix train still testing. Its branch stays where it is until the run ends.
   */
  test('keeps its run in progress: ticks leave its branch as it is', async () => {
    const { origin, checkout, fixTrain, fixture } = leftBehind('in_progress');
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
    expect(branchHead(origin, 'split-40-a')).toBe(fixTrain);
  }, 90_000);

  /**
   * Main doesn't require branches up to date, so a run that passed lands the fix train though main moved under it.
   * Rebuilding it would retest it for nothing (#2462).
   */
  test('is not rebuilt once its run has passed: ticks leave its branch as it is', async () => {
    const { origin, checkout, fixTrain, fixture } = leftBehind('completed');
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
    expect(branchHead(origin, 'split-40-a')).toBe(fixTrain);
  }, 90_000);
});
