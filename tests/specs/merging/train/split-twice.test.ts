/**
 * One regular train pull request can fail more than once while the halves of its first split are still open (#2722).
 * Its second split must start halves of its own and leave the first split's halves and their members alone. Driven
 * through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { describe, expect, test } from 'vitest';
import { bodyOf, buildBranch, contains, feeder, git, github, pathOf, repos, runLoop, type Sent, trainRun } from './train-loop.ts';

// The head of each pull request tf opened.
const opened = (sent: Sent[]) => sent.flatMap(request => (request.method === 'POST' && pathOf(request) === '/pulls' ? [String(bodyOf(request).head)] : []));

/** A train's second split while its first split's halves are open (#2722). */
describe.skip('Under merge = train, a train that fails twice splits into new halves each time', () => {
  /**
   * Train #40 failed with #12 and #15, which ride split-40-a and split-40-b. It was rebuilt with #18 and #21 and failed
   * again. The second split opens two new branches, and split-40-a and split-40-b still carry #12 and #15.
   */
  test('A second failure of train #40 splits #18 and #21 onto new branches and keeps #12 and #15 on split-40-a and split-40-b', async () => {
    const { origin, author, checkout, heads } = repos([12, 15, 18, 21]);
    const halfA = buildBranch(author, 'split-40-a', [12], heads);
    const halfB = buildBranch(author, 'split-40-b', [15], heads);
    const train = buildBranch(author, 'train', [18, 21], heads);
    const fixture = github([
      ...[12, 15, 18, 21].map(number => feeder(number, heads[number] ?? '')),
      { number: 40, ref: 'train', sha: train, autoMerge: true },
      { number: 41, ref: 'split-40-a', sha: halfA, autoMerge: true },
      { number: 42, ref: 'split-40-b', sha: halfB, autoMerge: true },
    ]);
    fixture.runs(train, trainRun(900, train, 'failure'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => opened(loop.sent()).length, { timeout: 30_000 }).toBe(2);
    const second = opened(loop.sent());
    expect(second.filter(head => head === 'split-40-a' || head === 'split-40-b')).toEqual([]);
    expect([contains(origin, heads[12] ?? '', 'refs/heads/split-40-a'), contains(origin, heads[15] ?? '', 'refs/heads/split-40-b')]).toEqual([true, true]);
    expect(second.map(head => [contains(origin, heads[18] ?? '', `refs/heads/${head}`), contains(origin, heads[21] ?? '', `refs/heads/${head}`)])).toEqual([
      [true, false],
      [false, true],
    ]);
    expect(git(origin, 'rev-parse', 'refs/heads/split-40-a')).toBe(halfA);
  }, 90_000);
});
