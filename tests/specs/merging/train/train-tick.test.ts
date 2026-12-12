/**
 * Under merge = "train", tf's loop runs the train machine, so a tick builds the train and opens its pull request
 * (#1818). Driven through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { bodyOf, branchHead, contains, feeder, git, github, mutation, pathOf, repos, runLoop } from './train-loop.ts';

/**
 * The train is main plus one merge commit per open pull request, so it tests the batch exactly as it would land. Its
 * own pull request gets auto-merge, since a green train is the only thing that moves main.
 */
test.skip('Under merge = train, a tick with two open pull requests builds train from main with both heads and opens its pull request with auto-merge on', async () => {
  const { origin, checkout, main, heads } = repos([12, 15]);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? '')]);
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => loop.sent().some(request => mutation(request, 'enablePullRequestAutoMerge')), { timeout: 30_000 }).toBe(true);
  const train = branchHead(origin, 'train');
  expect(train).not.toBe('');
  for (const head of [heads[12], heads[15]]) {
    expect(contains(origin, head ?? '', train)).toBe(true);
  }
  const merges = git(origin, 'rev-list', '--first-parent', '--merges', train).split('\n');
  expect(merges).toHaveLength(2);
  expect(merges.map(merge => git(origin, 'rev-parse', `${merge}^2`)).toSorted()).toEqual([heads[12], heads[15]].toSorted());
  expect(git(origin, 'rev-list', '--first-parent', '--max-parents=1', train)).toBe(main);
  const opened = loop.sent().find(request => request.method === 'POST' && pathOf(request) === '/pulls');
  expect(opened && bodyOf(opened)).toMatchObject({ head: 'train', base: 'main' });
  const autoMerge = loop.sent().find(request => mutation(request, 'enablePullRequestAutoMerge'));
  expect(autoMerge && mutation(autoMerge, 'enablePullRequestAutoMerge')).toEqual({ pullRequestId: 'PR_50', mergeMethod: 'MERGE' });
}, 90_000);

/** Without trains, the train tick must do nothing at all: no branch, and no call to GitHub about a train. */
test.skip('Under merge = main, a tick builds no train and sends nothing about one', async () => {
  const { origin, checkout, heads } = repos([12, 15], 'main');
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? '')]);
  const loop = await runLoop(checkout, fixture.dir);
  const polls = () => loop.sent().filter(request => pathOf(request) === '/pulls').length;
  await expect.poll(polls, { timeout: 30_000 }).toBeGreaterThan(2);
  // Four more polls of the open list, two seconds at least. A train tick starts on the first poll, and its first call reads
  // the rulesets.
  const seen = polls();
  await expect.poll(polls, { timeout: 30_000 }).toBeGreaterThanOrEqual(seen + 4);
  expect(branchHead(origin, 'train')).toBe('');
  const trainRequests = loop
    .sent()
    .filter(
      request =>
        pathOf(request).startsWith('/rulesets') ||
        pathOf(request).includes('train-tests.yml') ||
        (request.method !== 'GET' && (pathOf(request) === '/pulls' || pathOf(request) === '')),
    );
  expect(trainRequests).toEqual([]);
}, 90_000);
