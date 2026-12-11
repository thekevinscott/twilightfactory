/**
 * Each train batch gets a pull request of its own (#3510). When tf rebuilt the train it reused the open pull request,
 * so a failed batch's splits, named after that pull request, couldn't be told apart from the batch riding next. Driven
 * through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { bodyOf, buildBranch, feeder, github, pathOf, repos, runLoop, type Sent, trainRun } from './train-loop.ts';

const closedTrain = (sent: Sent[]) => sent.some(request => request.method === 'PATCH' && pathOf(request) === '/pulls/40' && bodyOf(request).state === 'closed');

const openedTrain = (sent: Sent[]) => sent.some(request => request.method === 'POST' && pathOf(request) === '/pulls' && bodyOf(request).head === 'train');

/**
 * Train #40's run was cancelled, so tf rebuilds it with its two pull requests. The rebuild is a new batch: tf closes #40
 * and opens a new train pull request, so a later failure splits under the new number.
 */
test('Under merge = train, a rebuilt train closes its old pull request and opens a new one', async () => {
  const { author, checkout, heads } = repos([12, 15]);
  const train = buildBranch(author, 'train', [12, 15], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
  fixture.runs(train, trainRun(900, train, 'cancelled'));
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => closedTrain(loop.sent()) && openedTrain(loop.sent()), { timeout: 30_000 }).toBe(true);
}, 90_000);
