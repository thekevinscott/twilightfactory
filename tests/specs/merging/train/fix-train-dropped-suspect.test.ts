/**
 * A suspect that a fix-train rebuild leaves out, because it conflicts with the new main, stays off the regular train
 * until its agent pushes (#2234). It extends #1804, which kept a suspect out only while its commits sat in a fix train.
 * Driven through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { bodyOf, buildBranch, commit, contains, feeder, git, github, type Listed, pathOf, pushPull, repos, runLoop, trainRun } from './train-loop.ts';

/**
 * Seen 2026-12-09: two suspects dropped from a rebuilt fix train rode the next regular train before their agents had
 * merged main in, and two trains failed with both aboard. A dropped suspect has no verdict yet, so it must wait for its
 * agent's push; once that push lands, it rides. GitHub still reports #12 as clean; only git finds the conflict.
 */
test.skip('A suspect left out of a fix-train rebuild for conflicting stays off the regular train until its agent pushes', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = buildBranch(author, 'split-40-a', [12, 15], heads);
  const pulls = (twelve: string, fix: Listed) => [feeder(12, twelve), feeder(15, heads[15] ?? ''), fix];
  const fixture = github(pulls(heads[12] ?? '', { number: 41, ref: 'split-40-a', sha: fixTrain, autoMerge: true, conflicting: true }));
  fixture.runs(fixTrain, trainRun(9, fixTrain, 'success'));
  writeFileSync(path.join(author, 'pull-12.txt'), 'from main\n');
  git(author, 'add', 'pull-12.txt');
  git(author, 'commit', '-q', '-m', 'from main');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const main = git(author, 'rev-parse', 'HEAD');
  fixture.mainHead(main);

  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => contains(origin, main, 'refs/heads/split-40-a'), { timeout: 30_000 }).toBe(true);
  expect(contains(origin, heads[12] ?? '', 'refs/heads/split-40-a')).toBe(false);
  expect(contains(origin, heads[15] ?? '', 'refs/heads/split-40-a')).toBe(true);
  const rebuilt = git(origin, 'rev-parse', 'refs/heads/split-40-a');
  fixture.listPulls(pulls(heads[12] ?? '', { number: 41, ref: 'split-40-a', sha: rebuilt, autoMerge: true }));
  const trainOpened = () => loop.sent().some(request => request.method === 'POST' && pathOf(request) === '/pulls' && bodyOf(request).head === 'train');
  const settled = loop.ticks();
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(settled + 6);
  expect(trainOpened()).toBe(false);
  expect(contains(origin, heads[12] ?? '', 'refs/heads/train')).toBe(false);

  git(author, 'checkout', '-q', 'issue-12');
  try {
    git(author, 'merge', '-q', 'main');
  } catch {
    commit(author, 'pull-12.txt');
  }
  const pushed = git(author, 'rev-parse', 'HEAD');
  git(author, 'checkout', '-q', 'main');
  pushPull(author, 12, pushed);
  fixture.listPulls(pulls(pushed, { number: 41, ref: 'split-40-a', sha: rebuilt, autoMerge: true }));
  await expect.poll(() => contains(origin, pushed, 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
}, 120_000);

/**
 * A rebuild that leaves a suspect out writes no record of it on the fix train (#2270). The regular train derives the
 * dropped suspect from git instead, so no bookkeeping commit lands on main with the fix train. Each merge names the
 * pull request's branch, as a regular train's does, so tf throughput can count its issue (#2727).
 */
test.skip('A fix-train rebuild that leaves a suspect out adds no commit beyond its merges', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const fixTrain = buildBranch(author, 'split-40-a', [12, 15], heads);
  const fixture = github([
    feeder(12, heads[12] ?? ''),
    feeder(15, heads[15] ?? ''),
    { number: 41, ref: 'split-40-a', sha: fixTrain, autoMerge: true, conflicting: true },
  ]);
  fixture.runs(fixTrain, trainRun(9, fixTrain, 'success'));
  writeFileSync(path.join(author, 'pull-12.txt'), 'from main\n');
  git(author, 'add', 'pull-12.txt');
  git(author, 'commit', '-q', '-m', 'from main');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const main = git(author, 'rev-parse', 'HEAD');
  fixture.mainHead(main);

  await runLoop(checkout, fixture.dir);
  await expect.poll(() => contains(origin, main, 'refs/heads/split-40-a'), { timeout: 30_000 }).toBe(true);
  expect(git(origin, 'log', '--format=%s', '--first-parent', 'refs/heads/split-40-a', '--not', 'refs/heads/main').split('\n')).toEqual([
    'Fix train: pull request #15 from issue-15',
  ]);
}, 120_000);
