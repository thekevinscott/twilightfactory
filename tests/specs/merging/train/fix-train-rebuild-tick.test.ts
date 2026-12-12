/**
 * A fix train that conflicts with main is rebuilt on main by the train tick itself (#2050). One merely behind main is
 * left as it is: main doesn't require branches up to date, so it lands once its tests pass (#2462). Driven through
 * `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { branchHead, buildBranch, contains, feeder, fixTrains, github, landOnMain, repos, runLoop, trainRun } from './train-loop.ts';

// A green fix train split-40-a of #12 and #15, open as pull request #41, and whether GitHub says #41 conflicts with main.
const greenFixTrain = (conflicting = false) => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = buildBranch(author, 'split-40-a', [12, 15], heads);
  const fixture = github([
    feeder(12, heads[12] ?? ''),
    feeder(15, heads[15] ?? ''),
    { number: 41, ref: 'split-40-a', sha: fixTrain, autoMerge: true, conflicting },
  ]);
  fixture.runs(fixTrain, trainRun(9, fixTrain, 'success'));
  return { origin, author, checkout, heads, fixTrain, fixture };
};

/**
 * A train landing while a fix train is open leaves that fix train behind main. Rebuilding it there would test it again
 * for nothing: its passed run stands and it lands as it is (#2462).
 */
test.skip('Under merge = train, ticks leave a green fix train behind main as it is', async () => {
  const { origin, author, checkout, fixTrain, fixture } = greenFixTrain();
  landOnMain(author);
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
  expect(branchHead(origin, 'split-40-a')).toBe(fixTrain);
}, 90_000);

/**
 * A fix train that conflicts with main can't land, so a tick rebuilds it on the new main with the same pull requests,
 * or it sits blocked and its members stay off every regular train (#2462).
 */
test.skip('Under merge = train, a tick rebuilds a fix train that conflicts with main on the new main with the same pull requests', async () => {
  const { origin, author, checkout, heads, fixture } = greenFixTrain(true);
  const main = landOnMain(author);
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => contains(origin, main, 'refs/heads/split-40-a'), { timeout: 30_000 }).toBe(true);
  for (const head of [heads[12], heads[15]]) {
    expect(contains(origin, head ?? '', 'refs/heads/split-40-a')).toBe(true);
  }
}, 90_000);

/**
 * The other side of the same check: a green fix train already on main's head is left as it is. Rebuilding it would
 * throw away its passed run and test it again for nothing.
 */
test.skip('Under merge = train, ticks leave a green fix train on the current main as it is', async () => {
  const { origin, checkout, fixTrain, fixture } = greenFixTrain();
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
  expect(branchHead(origin, 'split-40-a')).toBe(fixTrain);
}, 90_000);

/**
 * A fix train keeps its branch and pull request when its lowest-numbered member leaves, as a closed pull request does
 * (#2230). Renamed after the next member, the rebuild pushed a branch with no pull request and no run, and that member
 * sat on no train at all. No other train branch appears. It conflicts with main, since one merely behind main isn't rebuilt (#2462).
 */
test.skip('Under merge = train, a fix train rebuilt after its lowest member leaves keeps its branch and holds the rest', async () => {
  const { origin, author, checkout, heads, fixTrain, fixture } = greenFixTrain(true);
  const main = landOnMain(author);
  fixture.listPulls([feeder(15, heads[15] ?? ''), { number: 41, ref: 'split-40-a', sha: fixTrain, autoMerge: true, conflicting: true }]);
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => contains(origin, main, 'refs/heads/split-40-a'), { timeout: 30_000 }).toBe(true);
  expect(contains(origin, heads[15] ?? '', 'refs/heads/split-40-a')).toBe(true);
  expect(fixTrains(origin)).toEqual(['split-40-a']);
}, 90_000);
