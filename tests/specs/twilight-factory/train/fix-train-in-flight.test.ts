/**
 * When a failed train splits into several fix trains, each one that lands moves main and leaves the others behind it.
 * A fix train whose run is still in progress keeps that run: tf does not rebuild it until the run ends, so splitting n
 * pull requests costs about n runs rather than n squared (#2320). It still lands only on a green run of what it lands:
 * once its run ends behind main, it is rebuilt on the new main and tested again. Driven through `tf run` against a
 * local origin and fixture GitHub (#2370).
 */
import { describe, expect, test } from 'vitest';
import { branchHead, buildBranch, contains, feeder, github, landOnMain, repos, runLoop, trainRun } from './train-loop.ts';

// A fix train of #12 and #15, open as pull request #41 with one run on its head, then main moves under it, as when
// another fix train lands.
const leftBehind = (status: 'in_progress' | 'completed') => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = buildBranch(author, 'train-fix-12', [12, 15], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 41, ref: 'train-fix-12', sha: fixTrain, autoMerge: true }]);
  fixture.runs(fixTrain, trainRun(9, fixTrain, status === 'completed' ? 'success' : null, status));
  const main = landOnMain(author);
  return { origin, checkout, heads, fixTrain, fixture, main };
};

/** A fix train left behind main by another one landing, while its own run is in progress and after it ends (#2320). */
describe('Under merge = train, a fix train left behind main by another landing', () => {
  /**
   * Rebuilding it would force-push its branch and cancel its run, so every landing threw away the runs of every other
   * fix train still testing. Its branch stays where it is until the run ends.
   */
  test('keeps its run in progress: ticks leave its branch as it is', async () => {
    const { origin, checkout, fixTrain, fixture } = leftBehind('in_progress');
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
    expect(branchHead(origin, 'train-fix-12')).toBe(fixTrain);
  }, 90_000);

  /**
   * A run that passed on the old main says nothing about the new one, and main requires its check up to date, so once
   * the run ends the fix train is rebuilt on the new main to be tested again before it lands.
   */
  test('is rebuilt on the new main once its run has ended', async () => {
    const { origin, checkout, heads, fixture, main } = leftBehind('completed');
    await runLoop(checkout, fixture.dir);
    await expect.poll(() => contains(origin, main, 'refs/heads/train-fix-12'), { timeout: 30_000 }).toBe(true);
    for (const head of [heads[12], heads[15]]) {
      expect(contains(origin, head ?? '', 'refs/heads/train-fix-12')).toBe(true);
    }
  }, 90_000);
});
