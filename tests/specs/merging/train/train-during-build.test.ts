/**
 * A train tick doesn't wait on main's after_pull build (#2261). The train's fetches queue with the pull of main so
 * they never race it on a ref lock (#2239), but a build that runs for minutes must not hold up every landing and split.
 * Driven through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { contains, feeder, github, landOnMain, repos, runLoop } from './train-loop.ts';

const BUILD_SECONDS = 40;

/**
 * Main is one commit ahead of tf's checkout, so the loop pulls it at start and runs after_pull, a fake build that
 * marks its start, sleeps and marks its end. The train is built with the open pull request before the build ends.
 */
test.skip('A train tick builds the train while main is pulled and its after_pull still runs', async () => {
  const { root, author, origin, checkout, heads } = repos([12]);
  const started = path.join(root, 'build-started');
  const done = path.join(root, 'build-done');
  const build = `touch ${started}; sleep ${BUILD_SECONDS}; touch ${done}`;
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), `merge = "train"\nafter_pull = ${JSON.stringify(build)}\n`);
  landOnMain(author);
  const fixture = github([feeder(12, heads[12] ?? '')]);
  await runLoop(checkout, fixture.dir);
  await expect.poll(() => existsSync(started), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => contains(origin, heads[12] ?? '', 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
  expect(existsSync(done)).toBe(false);
}, 90_000);
