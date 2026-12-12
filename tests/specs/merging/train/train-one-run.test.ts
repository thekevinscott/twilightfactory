/**
 * A train head gets one test run, the "Train tests" run on its pull request, and tf reads that run (#1978). Driven
 * through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { buildBranch, feeder, fixTrains, github, pathOf, repos, runLoop, trainRun } from './train-loop.ts';

/** tf opens the train's pull request and dispatches no tests.yml run of its own. */
test.skip('Building a train dispatches no tests.yml run: its pull request runs "Train tests"', async () => {
  const { checkout, heads } = repos([12, 15]);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? '')]);
  const loop = await runLoop(checkout, fixture.dir, { refresh: 500 });
  await expect.poll(() => loop.sent().some(request => request.method === 'POST' && pathOf(request) === '/pulls'), { timeout: 30_000 }).toBe(true);
  // Two more train ticks after the one that opened the pull request, so a dispatch on its run's read would have gone out.
  const seen = loop.ticks();
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(seen + 2);
  expect(
    loop
      .sent()
      .filter(request => pathOf(request).endsWith('/dispatches'))
      .map(pathOf),
  ).toEqual([]);
}, 90_000);

/** tf judges a train by its "Train tests" run alone, so a passing tests.yml run on the same head doesn't land it. */
test.skip('A train whose "Train tests" run failed splits, though a tests.yml run on its head passed', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const train = buildBranch(author, 'train', [12, 15], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
  fixture.runs(train, trainRun(902, train, 'failure'));
  fixture.write(`actions/workflows/tests.yml/runs?head_sha=${train}.json`, {
    total_count: 1,
    workflow_runs: [{ ...trainRun(901, train, 'success'), display_title: 'Tests' }],
  });
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => fixTrains(origin), { timeout: 30_000 }).toEqual(['split-40-a', 'split-40-b']);
}, 90_000);
