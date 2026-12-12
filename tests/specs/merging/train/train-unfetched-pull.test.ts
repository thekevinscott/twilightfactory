/**
 * GitHub can list a pull request a second before its `refs/pull/N/head` exists. tf fetched every head in one git call,
 * so that one missing ref failed the whole train tick and the culprit check with it (#2238). Driven through `tf run`
 * against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { branchHead, commit, contains, feeder, git, github, repos, runLoop } from './train-loop.ts';

// The heads merged into the train, by each merge's second parent.
const riders = (origin: string, train: string) =>
  git(origin, 'rev-list', '--first-parent', '--merges', train)
    .split('\n')
    .filter(Boolean)
    .map(merge => git(origin, 'rev-parse', `${merge}^2`));

/**
 * The tick builds the train from the pull requests it could fetch, the culprit check still runs, and the pull request
 * whose ref was missing rides a later tick once its ref exists.
 */
test.skip('A pull request whose head ref does not exist yet is left for the next tick, and the train and culprit check still run', async () => {
  const { origin, author, checkout, main, heads } = repos([12]);
  git(author, 'checkout', '-q', '-B', 'issue-15', main);
  const head15 = commit(author, 'pull-15.txt');
  git(author, 'checkout', '-q', 'main');
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, head15)]);
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => branchHead(origin, 'train'), { timeout: 30_000 }).not.toBe('');
  expect(riders(origin, branchHead(origin, 'train'))).toEqual([heads[12]]);
  expect(await loop.prompt(12)).not.toContain('/actions/runs/');

  git(author, 'push', '-q', 'origin', `${head15}:refs/pull/15/head`);
  await expect.poll(() => contains(origin, head15, 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
  expect(contains(origin, heads[12] ?? '', 'refs/heads/train')).toBe(true);
}, 90_000);
