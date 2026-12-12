/**
 * Under merge = "train", a fix train of several pull requests whose run failed splits again on the next tick, so a
 * failed batch of three or more keeps narrowing until one pull request is named the culprit (#2049). Driven through
 * `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { bodyOf, buildBranch, contains, feeder, github, pathOf, repos, runLoop, trainRun } from './train-loop.ts';

/**
 * A failed batch of three or more always finds its culprit through a second split. If the tick skipped a failed fix
 * train, its members would wait forever: they are suspects, so they never ride the regular train, and no culprit is
 * named, so no agent starts.
 */
test.skip('Under merge = train, a tick on a failed fix train split-40-a of two pull requests splits it into split-40-aa and split-40-ab, one per pull request', async () => {
  const { origin, author, checkout, heads } = repos([12, 15, 18]);
  const fixTrain = buildBranch(author, 'split-40-a', [12, 15], heads);
  const fixture = github([
    feeder(12, heads[12] ?? ''),
    feeder(15, heads[15] ?? ''),
    feeder(18, heads[18] ?? ''),
    { number: 41, ref: 'split-40-a', sha: fixTrain, autoMerge: true },
  ]);
  fixture.runs(fixTrain, trainRun(900, fixTrain, 'failure'));
  const loop = await runLoop(checkout, fixture.dir);
  const opened = () => loop.sent().flatMap(request => (request.method === 'POST' && pathOf(request) === '/pulls' ? [bodyOf(request).head] : []));
  await expect.poll(opened, { timeout: 30_000 }).toEqual(expect.arrayContaining(['split-40-aa', 'split-40-ab']));
  const inside = (branch: string) => [12, 15, 18].map(number => contains(origin, heads[number] ?? '', `refs/heads/${branch}`));
  expect(inside('split-40-aa')).toEqual([true, false, false]);
  expect(inside('split-40-ab')).toEqual([false, true, false]);
}, 90_000);
