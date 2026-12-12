/**
 * A feeder that merges cleanly but whose merge commit git can't write is an error, not a conflict (#1905). tf used to
 * leave it out, push main's head as train, and open nothing, without a word. Driven through `tf run` against a local
 * origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { branchHead, feeder, git, github, pathOf, repos, runLoop } from './train-loop.ts';

/**
 * A merge that fails for a reason other than a conflict, here a signer that can't sign, as a loop without the bot's key
 * has, must fail loudly with git's reason. Pushing a train without the pull request would hide the problem.
 */
test.skip('A feeder that merges cleanly but whose merge commit git refuses to write fails the tick with git’s reason and pushes no train', async () => {
  const { origin, checkout, heads } = repos([12]);
  git(checkout, 'config', 'commit.gpgsign', 'true');
  git(checkout, 'config', 'gpg.program', 'false');
  git(checkout, 'config', 'gpg.format', 'openpgp');
  const fixture = github([feeder(12, heads[12] ?? '')]);
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(loop.output, { timeout: 30_000 }).toMatch(/gpg failed to sign/);
  expect(branchHead(origin, 'train')).toBe('');
  expect(loop.sent().some(request => request.method === 'POST' && pathOf(request) === '/pulls')).toBe(false);
}, 90_000);
