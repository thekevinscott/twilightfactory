/**
 * A failed train whose only pull request doesn't merge onto main settles: the build writes that pull request's head
 * under "Left out" in the train pull request's body, and the next tick reads it back and leaves the train alone
 * (#2053). Without this, a label or pattern drift between writer and reader rebuilds the train on every tick. Driven
 * through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { bodyOf, branchHead, feeder, git, github, listed, pathOf, repos, runLoop, trainRun } from './train-loop.ts';

const LEFT_OUT = "Left out, as they don't merge cleanly:";

/**
 * The first tick tries #12, can't merge it, and names its head under "Left out". The next ticks read that list back
 * from the train pull request and don't rebuild: the body is written once and `train` stays where it is. GitHub still
 * reports #12 as clean; only git finds the conflict.
 */
test.skip('Under merge = train, a failed train whose only pull request conflicts on merge is rebuilt once, not every tick', async () => {
  const { origin, author, checkout, heads } = repos([12]);
  writeFileSync(path.join(author, 'pull-12.txt'), 'from main\n');
  git(author, 'add', 'pull-12.txt');
  git(author, 'commit', '-q', '-m', 'from main');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/heads/main', 'HEAD:refs/heads/train');
  const train = git(author, 'rev-parse', 'HEAD');
  const head = heads[12] ?? '';
  const trainPull = { number: 40, ref: 'train', sha: train, autoMerge: true };
  const fixture = github([feeder(12, head), trainPull]);
  fixture.runs(train, trainRun(900, train, 'failure'));
  const loop = await runLoop(checkout, fixture.dir, { refresh: 3000 });
  const writes = () => loop.sent().filter(request => request.method === 'PATCH' && pathOf(request) === '/pulls/40');
  await expect.poll(() => writes().length, { timeout: 30_000 }).toBe(1);
  const written = String(bodyOf(writes()[0] ?? { method: '', url: '', body: '' })?.body);
  // GitHub keeps the body tf wrote.
  fixture.write('pulls/40.json', { ...listed(trainPull), body: written });
  expect(written.slice(written.indexOf(LEFT_OUT))).toContain(`#12 at ${head}`);
  const settled = loop.ticks();
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(settled + 6);
  expect(writes()).toHaveLength(1);
  expect(branchHead(origin, 'train')).toBe(train);
}, 90_000);
