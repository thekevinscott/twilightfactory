/**
 * Under merge = "train", a train that failed with two pull requests on it names no culprit when one of them pushes
 * after the run: the one left still splits off, and only a fix train of one names it (#1805, #1856, #1975). Seen on
 * train 5, whose failure went to one rider's agent while the failing spec belonged to the other (#3135). Driven
 * through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { buildBranch, commit, contains, feeder, fixTrains, git, github, pushPull, repos, runLoop, trainRun } from './train-loop.ts';

/**
 * Train 5, pull request #41 on `train-5`, rode #12 and #15, and its run failed. #12 then pushed, so its new head is on
 * no train. #15 is not the culprit: it rides a fix train of its own first, and its agent starts only if that one fails.
 */
test.skip('Under merge = train, a failed two-rider train whose other rider pushed starts no agent and splits the rider left onto split-41-a', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const failed = buildBranch(author, 'train-5', [12, 15], heads);
  git(author, 'checkout', '-q', '-B', 'issue-12', heads[12] ?? '');
  const pushed = commit(author, 'more-12.txt');
  pushPull(author, 12, pushed);
  git(author, 'checkout', '-q', 'main');
  const fixture = github([feeder(12, pushed), feeder(15, heads[15] ?? ''), { number: 41, ref: 'train-5', sha: failed, autoMerge: true }]);
  fixture.runs(failed, trainRun(900, failed, 'failure'));
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
  expect(loop.starts(15)).toBe(0);
  await expect.poll(() => fixTrains(origin), { timeout: 30_000 }).toContain('split-41-a');
  expect(contains(origin, heads[15] ?? '', 'refs/heads/split-41-a')).toBe(true);
  expect(contains(origin, pushed, 'refs/heads/split-41-a')).toBe(false);
}, 90_000);
