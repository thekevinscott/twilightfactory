/**
 * A fix train whose members have all left, as when a culprit's agent pushes a fix, is deleted by the train tick (#2051).
 * That deletion is what lets the pushed pull request ride the regular train again: while its old commits sit in an open
 * fix train, it stays a suspect and is kept off every train. Driven through `tf run` against a local origin and fixture
 * GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { branchHead, buildBranch, commit, contains, feeder, git, github, pushPull, repos, runLoop } from './train-loop.ts';

/**
 * One tick deletes the emptied fix train and puts the culprit's pushed head on the regular train. If the deletion broke,
 * the culprit would stay a suspect forever and never land.
 */
test("Under merge = train, a fix train whose culprit pushed a fix is deleted, and the culprit's new head rides the regular train", async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = buildBranch(author, 'train-fix-12', [12], heads);
  git(author, 'checkout', '-q', 'issue-12');
  const fixed = commit(author, 'pull-12-fix.txt');
  pushPull(author, 12, fixed);
  git(author, 'checkout', '-q', 'main');
  const fixture = github([feeder(12, fixed), feeder(15, heads[15] ?? ''), { number: 41, ref: 'train-fix-12', sha: fixTrain, autoMerge: true }]);
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => branchHead(origin, 'train-fix-12'), { timeout: 30_000 }).toBe('');
  await expect.poll(() => contains(origin, fixed, 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
}, 90_000);
