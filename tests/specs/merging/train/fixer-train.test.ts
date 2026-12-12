/**
 * The fixer's pull request skips the regular train. When main fails, tf files a `red` issue and its agent's pull request
 * fixes main, so it must not wait behind a train in flight or ride with others that could fail it. tf tests it on its
 * own, as a fork, and lands it as soon as its tests pass (#2465). Driven through `tf run` against a local origin and
 * fixture GitHub (#2370).
 */
import { describe, expect, test } from 'vitest';
import { bodyOf, branchHead, buildBranch, contains, feeder, github, listed, mutation, pathOf, repos, runLoop, trainRun } from './train-loop.ts';

// Issue #14 is the fixer's `red` issue; pull request #15, from its branch issue-14, is the fixer's pull request.
const FIXER_ISSUE = { number: 14, title: 'main fails at 1234567', body: 'tests.yml run 9 on main failed', labels: [{ name: 'red' }], state: 'open' };

const withFixer = (fixture: ReturnType<typeof github>) => fixture.write('issues?labels=red&state=open&per_page=100.json', [FIXER_ISSUE]);

/** A fixer's pull request under trains (#2465). */
describe.skip("Under merge = train, the fixer's pull request", () => {
  /**
   * A train in flight leaves `train` alone, so any other pull request waits for it. The fixer's doesn't: it gets a
   * fork of its own on main at once, whose pull request into main lands it when its run passes.
   */
  test('gets a fork of its own with auto-merge on while a train is in flight, and the train is left alone', async () => {
    const { origin, author, checkout, heads } = repos([12, 15]);
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([
      feeder(12, heads[12] ?? ''),
      { number: 15, ref: 'issue-14', sha: heads[15] ?? '' },
      { number: 40, ref: 'train', sha: train, autoMerge: true },
    ]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    fixture.write('pulls.json', listed({ number: 41, ref: 'fork-15', sha: '' }));
    withFixer(fixture);
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'fork-15'), { timeout: 30_000 }).not.toBe('');
    expect(contains(origin, heads[15] ?? '', 'refs/heads/fork-15')).toBe(true);
    expect(contains(origin, heads[12] ?? '', 'refs/heads/fork-15')).toBe(false);
    await expect.poll(() => loop.sent().some(request => mutation(request, 'enablePullRequestAutoMerge')), { timeout: 30_000 }).toBe(true);
    const opened = loop.sent().filter(request => request.method === 'POST' && pathOf(request) === '/pulls');
    expect(opened.map(request => [bodyOf(request).head, bodyOf(request).base])).toEqual([['fork-15', 'main']]);
    expect(branchHead(origin, 'train')).toBe(train);
  }, 90_000);

  /** With no train open, the next train is built without the fixer's pull request, which is tested on its own. */
  test('stays off the regular train built beside it', async () => {
    const { origin, checkout, heads } = repos([12, 15]);
    const fixture = github([feeder(12, heads[12] ?? ''), { number: 15, ref: 'issue-14', sha: heads[15] ?? '' }]);
    withFixer(fixture);
    await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'train'), { timeout: 30_000 }).not.toBe('');
    await expect.poll(() => branchHead(origin, 'fork-15'), { timeout: 30_000 }).not.toBe('');
    expect(contains(origin, heads[12] ?? '', 'refs/heads/train')).toBe(true);
    expect(contains(origin, heads[15] ?? '', 'refs/heads/train')).toBe(false);
  }, 90_000);
});
