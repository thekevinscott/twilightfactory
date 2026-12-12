/**
 * A train rebuilt with nothing to carry, as when its lone rider is held as the culprit on a quiet repo, holds nothing
 * beyond main. Whether GitHub closes a pull request whose head equals its base is unconfirmed, so tf must not rely on
 * it: an empty train pull request left open would sit with no tests, and the culprit's fix would wait on it (#2065).
 * Driven through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, onTestFinished, test } from 'vitest';
import {
  bodyOf,
  branchHead,
  buildBranch,
  commit,
  contains,
  feeder,
  git,
  github,
  type Listed,
  pathOf,
  type Sent,
  pushPull,
  repos,
  runLoop,
  trainRun,
} from './train-loop.ts';

/**
 * With the culprit held and nothing else waiting, the train is rebuilt empty. Even if GitHub keeps that pull request
 * open, the culprit's fix rides a train once it is pushed, rather than waiting on one nothing tests.
 */
test.skip('Under merge = train, a held culprit whose fix is pushed on a quiet repo rides the next train even if GitHub keeps the empty train pull request open', async () => {
  const { origin, author, checkout, heads } = repos([12]);
  const failed = buildBranch(author, 'train', [12], heads);
  const fixture = github([]);
  fixture.runs(failed, trainRun(7, failed, 'failure'));
  let sent: () => Sent[] = () => [];
  const closed = () => sent().some(request => request.method === 'PATCH' && pathOf(request) === '/pulls/40' && bodyOf(request).state === 'closed');
  // #40 follows origin's train and stays open, even once train equals main, until tf closes it.
  let culprit = feeder(12, heads[12] ?? '');
  let last = '';
  const sync = () => {
    const train: Listed[] = closed() ? [] : [{ number: 40, ref: 'train', sha: branchHead(origin, 'train'), autoMerge: true }];
    const text = JSON.stringify([culprit, ...train]);
    if (text !== last) {
      last = text;
      fixture.listPulls([culprit, ...train]);
    }
  };
  sync();
  const loop = await runLoop(checkout, fixture.dir);
  ({ sent } = loop);
  const timer = setInterval(sync, 200);
  onTestFinished(() => clearInterval(timer));
  await expect.poll(() => contains(origin, 'refs/heads/train', 'refs/heads/main'), { timeout: 30_000 }).toBe(true);
  git(author, 'checkout', '-q', '-B', 'issue-12', heads[12] ?? '');
  const fixed = commit(author, 'fix-12.txt');
  pushPull(author, 12, fixed);
  culprit = feeder(12, fixed);
  sync();
  await expect.poll(() => contains(origin, fixed, 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
}, 90_000);
