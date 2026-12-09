/**
 * A fix train left behind main by a landed train is rebuilt on the new main by the train tick itself (#2050). Main's
 * ruleset requires "Train tests" up to date (#1877), so without the rebuild a fix train behind main never lands.
 * Driven through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { branchHead, buildBranch, contains, feeder, github, landOnMain, repos, runLoop, trainRun } from './train-loop.ts';

// A green fix train of #12 and #15, open as pull request #41.
const greenFixTrain = () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = buildBranch(author, 'train-fix-12', [12, 15], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 41, ref: 'train-fix-12', sha: fixTrain, autoMerge: true }]);
  fixture.runs(fixTrain, trainRun(9, fixTrain, 'success'));
  return { origin, author, checkout, heads, fixTrain, fixture };
};

/**
 * A train landing while a fix train is open leaves that fix train behind main, even a green one. A tick must rebuild
 * it on the new main with the same pull requests, or it sits blocked and its members stay off every regular train.
 */
test('Under merge = train, a tick rebuilds a fix train behind main on the new main with the same pull requests', async () => {
  const { origin, author, checkout, heads, fixture } = greenFixTrain();
  const main = landOnMain(author);
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => contains(origin, main, 'refs/heads/train-fix-12'), { timeout: 30_000 }).toBe(true);
  for (const head of [heads[12], heads[15]]) {
    expect(contains(origin, head ?? '', 'refs/heads/train-fix-12')).toBe(true);
  }
}, 90_000);

/**
 * The other side of the same check: a green fix train already on main's head is left as it is. Rebuilding it would
 * throw away its passed run and test it again for nothing.
 */
test('Under merge = train, ticks leave a green fix train on the current main as it is', async () => {
  const { origin, checkout, fixTrain, fixture } = greenFixTrain();
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
  expect(branchHead(origin, 'train-fix-12')).toBe(fixTrain);
}, 90_000);
