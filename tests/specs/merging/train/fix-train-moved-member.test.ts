/**
 * A failed train that carried more than one pull request names no culprit, even once all but one of them have pushed
 * since its run (#3279). The run tested them together, so it says nothing about the one left alone. Driven through
 * `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { buildBranch, commit, contains, feeder, git, github, pushPull, repos, runLoop, trainRun } from './train-loop.ts';

// `train-2`, pull request #40, built from main with #12 and #15; its run 900 failed. Then #15's agent pushed a new head.
const movedAfterFailure = () => {
  const setup = repos([12, 15]);
  const failed = buildBranch(setup.author, 'train-2', [12, 15], setup.heads);
  git(setup.author, 'checkout', '-q', 'issue-15');
  const pushed = commit(setup.author, 'fix-15.txt');
  git(setup.author, 'checkout', '-q', 'main');
  pushPull(setup.author, 15, pushed);
  const fixture = github([feeder(12, setup.heads[12] ?? ''), feeder(15, pushed), { number: 40, ref: 'train-2', sha: failed, autoMerge: true }]);
  fixture.runs(failed, trainRun(900, failed, 'failure'));
  return { ...setup, fixture };
};

/**
 * Seen 2026-12-11: train 2 failed with #3035 and #3058 aboard. #3058 pushed, and #3035's agent got the run's failures,
 * which came from #3058. The pull request left aboard must be tested alone before its agent gets any failures.
 */
test.skip("Under merge = train, a failed two-member train whose other member pushed does not start the remaining one's agent", async () => {
  const { origin, checkout, heads, fixture } = movedAfterFailure();
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => contains(origin, heads[12] ?? '', 'refs/heads/split-40-a'), { timeout: 30_000 }).toBe(true);
  expect(loop.starts(12)).toBe(0);
}, 90_000);
