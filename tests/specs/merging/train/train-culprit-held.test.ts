/**
 * A failed train's lone culprit holds back only itself (#1961). The pull requests waiting behind it ride the next train
 * while its agent works on a fix, and main moving (#1992) or a pushed fix (#2052) puts it back on a train. Driven
 * through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { describe, expect, onTestFinished, test } from 'vitest';
import {
  branchHead,
  buildBranch,
  commit,
  contains,
  feeder,
  git,
  type Listed,
  github,
  landOnMain,
  pathOf,
  bodyOf,
  pushPull,
  repos,
  runLoop,
  trainRun,
} from './train-loop.ts';

// GitHub's side of a train pull request #40: it lists origin's train head, with no run until the spec writes one, and
// drops out of the list once train holds nothing beyond main.
const followTrain = (origin: string, fixture: ReturnType<typeof github>, feeders: Listed[]) => {
  let open = feeders;
  let last = '';
  const sync = () => {
    const head = branchHead(origin, 'train');
    const pulls = head === '' || contains(origin, head, 'refs/heads/main') ? open : [...open, { number: 40, ref: 'train', sha: head, autoMerge: true }];
    const text = JSON.stringify(pulls);
    if (text !== last) {
      last = text;
      fixture.listPulls(pulls);
    }
  };
  sync();
  const timer = setInterval(sync, 200);
  onTestFinished(() => clearInterval(timer));
  return (next: Listed[]) => {
    open = next;
    sync();
  };
};

// Train pull request #40 holds only #12, and its run 7 failed. The other pull requests wait behind it.
const held = (pulls: number[]) => {
  const setup = repos(pulls);
  const train = buildBranch(setup.author, 'train', [12], setup.heads);
  const fixture = github([]);
  fixture.runs(train, trainRun(7, train, 'failure'));
  fixture.failedJob(7);
  const feeders = pulls.map(number => feeder(number, setup.heads[number] ?? ''));
  const list = followTrain(setup.origin, fixture, feeders);
  return { ...setup, train, fixture, feeders, list };
};

/** While its agent works, the culprit stays off train and the pull requests behind it move on. */
describe('A held culprit', () => {
  /** The next train is built from the waiting pull requests, and the culprit is left off it. */
  test("Under merge = train, a failed one-rider train whose culprit hasn't pushed is rebuilt with the waiting pull requests and without the culprit", async () => {
    const { origin, checkout, heads, train, fixture } = held([12, 15]);
    await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'train'), { timeout: 30_000 }).not.toBe(train);
    await expect.poll(() => contains(origin, heads[15] ?? '', 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
    expect(contains(origin, heads[12] ?? '', 'refs/heads/train')).toBe(false);
  }, 90_000);

  /**
   * The culprit gets no fix train pull request of its own, so its failed head isn't tested again, and it stays named the
   * culprit until it pushes: its agent's task still carries the failed run.
   */
  test("Under merge = train, a failed one-rider train's culprit is held off train without a fix train pull request, so its failed head isn't tested again, and stays the culprit", async () => {
    const { origin, checkout, heads, fixture } = held([12, 15]);
    const loop = await runLoop(checkout, fixture.dir, { mod: true });
    await expect.poll(() => contains(origin, heads[15] ?? '', 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
    const settled = loop.ticks();
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(settled + 4);
    const opened = loop
      .sent()
      .filter(request => request.method === 'POST' && pathOf(request) === '/pulls' && String(bodyOf(request)?.head).startsWith('train-fix-'));
    expect(opened).toEqual([]);
    expect(loop.starts(12)).toBe(1);
    expect(await loop.prompt(12)).toContain('/actions/runs/7');
  }, 90_000);
});

/** What puts a held culprit back on a train. */
describe('Releasing a held culprit', () => {
  /**
   * A culprit that failed only on flaky specs gets no commit from its agent, which writes only a comment. Main moving on
   * puts it back on a train, tested with the new main rather than at the head that failed (#1992). The train in flight
   * isn't rebuilt for it when main moves (#2462), so it rides the train after that one lands.
   */
  test('Under merge = train, a held culprit whose agent pushed nothing rides a later train once main gains a commit', async () => {
    const { origin, author, checkout, heads, fixture } = held([12, 15]);
    await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'train-fix-12'), { timeout: 30_000 }).not.toBe('');
    await expect.poll(() => contains(origin, heads[15] ?? '', 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
    fixture.mainHead(landOnMain(author));
    await expect.poll(() => branchHead(origin, 'train-fix-12'), { timeout: 30_000 }).toBe('');
    expect(contains(origin, heads[12] ?? '', 'refs/heads/train')).toBe(false);
    // The train in flight lands, as GitHub lands it once its run passes.
    git(author, 'fetch', '-q', 'origin');
    git(author, 'merge', '-q', '--no-ff', '-m', 'Merge train', 'origin/train');
    git(author, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    fixture.mainHead(git(author, 'rev-parse', 'HEAD'));
    await expect.poll(() => contains(origin, heads[12] ?? '', 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
  }, 90_000);

  /**
   * The usual way out for a culprit: its agent pushes a fix. That push alone frees it, so the fix rides the next train
   * even on a quiet repo where main never moves (#2052). #12 rides alone: a second pull request would ride the train
   * built without #12, and #12 would wait for that one to land.
   */
  test('Under merge = train, a held culprit whose agent pushes a fix is released and rides the next train', async () => {
    const { origin, author, checkout, heads, fixture, list } = held([12]);
    await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'train-fix-12'), { timeout: 30_000 }).not.toBe('');
    git(author, 'checkout', '-q', '-B', 'issue-12', heads[12] ?? '');
    const fixed = commit(author, 'fix-12.txt');
    pushPull(author, 12, fixed);
    list([feeder(12, fixed)]);
    await expect.poll(() => branchHead(origin, 'train-fix-12'), { timeout: 30_000 }).toBe('');
    await expect.poll(() => contains(origin, fixed, 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
  }, 90_000);
});
