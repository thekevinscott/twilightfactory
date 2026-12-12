/**
 * A ref lock left behind by a git process that died doesn't block the loop's fetches (#3633). A killed fetch left
 * `refs/remotes/origin/train-3.lock` in the main checkout with no git running, and every fetch in the repository failed
 * on it for 45 minutes, tf's and its agents' alike. Driven through `tf run` against a local origin and fixture GitHub.
 */
import { utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildBranch, feeder, git, github, landOnMain, repos, runLoop } from './train-loop.ts';

/**
 * An hour-old lock on the remote-tracking ref of a fix train that moved on origin sits in tf's checkout. The loop
 * still pulls main and brings in the fix train's new head.
 */
test.skip('A stale ref lock from a dead git process does not block the loop fetching', async () => {
  const { author, checkout, heads } = repos([12]);
  buildBranch(author, 'train-3', [12], heads);
  git(checkout, 'fetch', '-q', 'origin');
  const lock = path.join(checkout, '.git', 'refs', 'remotes', 'origin', 'train-3.lock');
  writeFileSync(lock, '');
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(lock, hourAgo, hourAgo);
  const main = landOnMain(author, 'after-lock.txt');
  const moved = buildBranch(author, 'train-3', [12], heads);
  const fixture = github([feeder(12, heads[12] ?? '')]);
  fixture.mainHead(main);
  await runLoop(checkout, fixture.dir, { refresh: 200 });
  await expect.poll(() => git(checkout, 'rev-parse', 'HEAD'), { timeout: 30_000 }).toBe(main);
  expect(git(checkout, 'rev-parse', 'refs/remotes/origin/train-3')).toBe(moved);
}, 60_000);
