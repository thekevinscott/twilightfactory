/**
 * The loop's git fetches don't race each other on ref locks (#2239). A train tick fetches main and the fix trains while
 * the loop pulls main in the same checkout; two fetches that update `refs/remotes/origin/main` at once fail with
 * `cannot lock ref`, which showed in the pane as a couldn't-pull-main error. Driven through `tf run` against a local
 * origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { buildBranch, feeder, git, github, landOnMain, repos, runLoop } from './train-loop.ts';

/**
 * Main and a fix train move, several rounds over, while the loop ticks the train every few hundred milliseconds and
 * pulls main on each new head. Every round's main gets pulled, and no pull or train tick fails on a ref lock.
 */
test('A train tick fetching while main is pulled never fails on a ref lock', async () => {
  const { author, checkout, heads } = repos([12]);
  const fixTrain = buildBranch(author, 'train-fix-12', [12], heads);
  const pulls = (sha: string) => [feeder(12, heads[12] ?? ''), { number: 41, ref: 'train-fix-12', sha, autoMerge: true }];
  const fixture = github(pulls(fixTrain));
  const loop = await runLoop(checkout, fixture.dir, { refresh: 200 });
  for (let round = 0; round < 10; round += 1) {
    const main = landOnMain(author, `main-${round}.txt`);
    const moved = buildBranch(author, 'train-fix-12', [12], heads);
    fixture.mainHead(main);
    fixture.listPulls(pulls(moved));
    await expect.poll(() => git(checkout, 'rev-parse', 'HEAD'), { timeout: 30_000 }).toBe(main);
  }
  const failures = loop
    .output()
    .split('\n')
    .filter(line => /cannot lock ref|did not pull main/.test(line));
  expect(failures).toEqual([]);
}, 120_000);
