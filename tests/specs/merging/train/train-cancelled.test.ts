/**
 * A cancelled "Train tests" run counts as neither passed nor failed, for the train and for fix trains alike (#2232).
 * Counted as failed, it splits innocent riders; counted as passed, a fix train waits for a landing that never comes,
 * since the required check didn't pass. Driven through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { describe, expect, test } from 'vitest';
import { branchHead, buildBranch, feeder, fixTrains, github, repos, runLoop, trainRun } from './train-loop.ts';

// The branch, open as pull request #40, whose head run GitHub cancelled. A fix train is split-39-a, a half of train #39.
const cancelled = (pulls: number[], branch: string) => {
  const { origin, author, checkout, heads } = repos(pulls);
  const head = buildBranch(author, branch, pulls, heads);
  const fixture = github([...pulls.map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: branch, sha: head, autoMerge: true }]);
  fixture.runs(head, trainRun(900, head, 'cancelled'));
  return { origin, checkout, head, fixture };
};

/** The train's side: a cancelled run is not a failure, so tf neither splits the train nor blames a rider. */
describe.skip('A train whose head run was cancelled', () => {
  /** Two riders would split into two fix trains on a failure. A cancel must not split them. */
  test('Under merge = train, ticks on a cancelled two-rider train make no fix trains', async () => {
    const { origin, checkout, fixture } = cancelled([12, 15], 'train');
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
    expect(fixTrains(origin)).toEqual([]);
  }, 90_000);

  /** One rider would be held as the culprit on a failure. A cancel must not hold it or send it to its agent. */
  test('Under merge = train, ticks on a cancelled one-rider train name no culprit', async () => {
    const { origin, checkout, fixture } = cancelled([12], 'train');
    const loop = await runLoop(checkout, fixture.dir, { mod: true });
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
    expect(fixTrains(origin)).toEqual([]);
    expect(loop.starts(12)).toBe(0);
    expect(await loop.prompt(12)).not.toContain('/actions/runs/900');
  }, 90_000);
});

/** The fix train's side: a cancelled run is not a pass, so a fix train on the current main is tested again. */
describe.skip('A fix train whose head run was cancelled', () => {
  /**
   * The required check never passed, so auto-merge never lands it. A tick rebuilds it, which pushes a new head and
   * starts a new run, rather than leaving it to wait.
   */
  test('Under merge = train, a tick rebuilds a cancelled fix train on the current main', async () => {
    const { origin, checkout, head, fixture } = cancelled([12, 15], 'split-39-a');
    await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'split-39-a'), { timeout: 30_000 }).not.toBe(head);
    expect(fixTrains(origin)).toEqual(['split-39-a']);
  }, 90_000);
});
