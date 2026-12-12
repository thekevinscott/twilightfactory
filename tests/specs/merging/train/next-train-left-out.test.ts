/**
 * A second regular train that leaves a pull request out, because it conflicts with another of its pull requests, does
 * not keep it (#2721). Seen 2026-12-10: train-fix-2682 was asked for 15 pull requests and merged 11; its body still
 * listed all 15, and the 4 left out rode no train after it, though each merged cleanly onto main. Driven through
 * `tf run` against a local origin and fixture GitHub (#2370).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { bodyOf, buildBranch, contains, feeder, git, github, pathOf, repos, runLoop, type Sent, trainRun } from './train-loop.ts';

const hourAgo = () => new Date(Date.now() - 60 * 60_000).toISOString();

// #12 rides a train in flight. #13 and #14 have waited an hour behind it, and both write shared.txt, so whichever
// merges second conflicts. Each merges cleanly onto main alone.
const setUp = () => {
  process.env.GIT_COMMITTER_DATE = hourAgo();
  try {
    const made = repos([12, 13, 14]);
    const { author, heads } = made;
    for (const number of [13, 14]) {
      git(author, 'checkout', '-q', `issue-${number}`);
      writeFileSync(path.join(author, 'shared.txt'), `from #${number}\n`);
      git(author, 'add', 'shared.txt');
      git(author, 'commit', '-q', '-m', `shared from #${number}`);
      heads[number] = git(author, 'rev-parse', 'HEAD');
      git(author, 'push', '-q', '--force', 'origin', `HEAD:refs/pull/${number}/head`, `HEAD:refs/heads/issue-${number}`);
    }
    git(author, 'checkout', '-q', 'main');
    return made;
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
};

const opening = (sent: Sent[], head: string) =>
  sent.find(request => request.method === 'POST' && pathOf(request) === '/pulls' && bodyOf(request).head === head);

/** What tf does with a pull request a second train couldn't merge (#2721). */
describe.skip('Under merge = train, a pull request left out of a second train', () => {
  /** The second train's pull request lists what it carries, so nobody reads #14 as aboard. */
  test("is not listed in the second train's pull request body", async () => {
    const { origin, author, checkout, heads } = setUp();
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([...[12, 13, 14].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => opening(loop.sent(), 'train-2'), { timeout: 30_000 }).toBeDefined();
    expect(contains(origin, heads[13] ?? '', 'refs/heads/train-2')).toBe(true);
    expect(contains(origin, heads[14] ?? '', 'refs/heads/train-2')).toBe(false);
    const body = String(bodyOf(opening(loop.sent(), 'train-2') ?? { method: '', url: '', body: '' }).body);
    expect(body).toContain('#13');
    expect(body).not.toContain('#14');
  }, 90_000);

  /**
   * Once the train in flight lands, the next regular train carries #14: it merges onto main, and it was never on the
   * second train, so nothing holds it back.
   */
  test('rides the next regular train', async () => {
    const { origin, author, checkout, heads } = setUp();
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([...[12, 13, 14].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => opening(loop.sent(), 'train-2'), { timeout: 30_000 }).toBeDefined();
    const second = git(origin, 'rev-parse', 'refs/heads/train-2');

    git(origin, 'update-ref', 'refs/heads/main', train);
    fixture.mainHead(train);
    fixture.runs(second, trainRun(10, second, null, 'in_progress'));
    fixture.listPulls([feeder(13, heads[13] ?? ''), feeder(14, heads[14] ?? ''), { number: 41, ref: 'train-2', sha: second, autoMerge: true }]);
    await expect.poll(() => contains(origin, heads[14] ?? '', 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
    expect(contains(origin, heads[13] ?? '', 'refs/heads/train')).toBe(false);
  }, 120_000);
});
