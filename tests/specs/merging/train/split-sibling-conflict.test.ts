/**
 * A member of a failed train that its split leaves out, because it conflicts with another member and not with main,
 * still has no verdict, so it stays off the regular train (#2731). #2721 let a pull request a fix train left out ride
 * whenever it merges onto main; that is right for a second train's left-outs, which were never on a failed train, but
 * it freed suspects too (#1804, #2234). Seen 2026-12-09: train 3161c472 failed twice that way. Driven through `tf run`
 * against a local origin and fixture GitHub (#2370).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildBranch, contains, feeder, git, github, repos, runLoop, trainRun } from './train-loop.ts';

/**
 * Train #40 failed with #12, #13 and #14. Its half split-40-a was asked for #12 and #13, but both write shared.txt, so
 * it merged only #13. #12 merges onto main alone. #15 was never on a train and rides, so the regular train gets built.
 */
test.skip('A suspect a split left out for conflicting with another member stays off the regular train', async () => {
  const { origin, author, checkout, heads } = repos([12, 13, 14, 15]);
  for (const number of [12, 13]) {
    git(author, 'checkout', '-q', `issue-${number}`);
    writeFileSync(path.join(author, 'shared.txt'), `from #${number}\n`);
    git(author, 'add', 'shared.txt');
    git(author, 'commit', '-q', '-m', `shared from #${number}`);
    heads[number] = git(author, 'rev-parse', 'HEAD');
    git(author, 'push', '-q', '--force', 'origin', `HEAD:refs/pull/${number}/head`, `HEAD:refs/heads/issue-${number}`);
  }
  git(author, 'checkout', '-q', 'main');
  const halfA = buildBranch(author, 'split-40-a', [13], heads);
  const halfB = buildBranch(author, 'split-40-b', [14], heads);
  const fixture = github([
    ...[12, 13, 14, 15].map(number => feeder(number, heads[number] ?? '')),
    { number: 41, ref: 'split-40-a', sha: halfA, autoMerge: true },
    { number: 42, ref: 'split-40-b', sha: halfB, autoMerge: true },
  ]);
  fixture.runs(halfA, trainRun(9, halfA, null, 'in_progress'));
  fixture.runs(halfB, trainRun(10, halfB, null, 'in_progress'));

  await runLoop(checkout, fixture.dir);
  await expect.poll(() => contains(origin, heads[15] ?? '', 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
  expect(contains(origin, heads[12] ?? '', 'refs/heads/train')).toBe(false);
}, 90_000);
