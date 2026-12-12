/**
 * `tf pause` stops a running loop's machines and drops what it holds, and `tf resume` starts them again on the repo and
 * GitHub as they are then, as a fresh loop would. Specs share one loop per file this way and reset it between tests, so
 * they no longer pay a loop's start in every test (#3669).
 */
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { buildBranch, feeder, fixTrains, git, github, repos, runLoop, trainRun } from '../../merging/train/train-loop.ts';

// `tf <command>` in the checkout, with the loop's env so it finds the loop's socket. Resolves to its exit code.
const tf = async (cwd: string, env: NodeJS.ProcessEnv, command: string) => {
  try {
    await promisify(execFile)(cli[0], [...cli.slice(1), command], { cwd, env });
    return 0;
  } catch (error) {
    return (error as { code?: number }).code ?? 1;
  }
};

/**
 * A paused loop ticks no more, and a resumed one acts again on what it finds. Here the split it made is undone while it
 * is paused, on origin and in its checkout's copy of tf's files, and the resumed loop splits the failed train again. A
 * loop that kept its old reads or files would see the split as done.
 */
test('tf pause stops the loop, and tf resume starts it again on the repo and GitHub as they are now', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const train = buildBranch(author, 'train', [12, 15], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
  fixture.runs(train, trainRun(900, train, 'failure'));
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => fixTrains(origin), { timeout: 30_000 }).toEqual(['split-40-a', 'split-40-b']);

  expect(await tf(checkout, loop.env, 'pause')).toBe(0);
  const ticks = loop.ticks();
  await sleep(3000);
  expect(loop.ticks()).toBe(ticks);

  git(origin, 'branch', '-D', 'split-40-a', 'split-40-b');
  git(checkout, 'fetch', '-q', '--prune', 'origin');
  git(checkout, 'clean', '-qffdx');
  git(checkout, 'worktree', 'prune');
  git(checkout, 'checkout', '-q', '-f', 'main');
  for (const branch of git(checkout, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')) {
    if (branch !== 'main') {
      git(checkout, 'branch', '-q', '-D', branch);
    }
  }
  // The repo's config is untracked here, so the clean took it.
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  expect(fixTrains(origin)).toEqual([]);

  expect(await tf(checkout, loop.env, 'resume')).toBe(0);
  await expect.poll(() => fixTrains(origin), { timeout: 30_000 }).toEqual(['split-40-a', 'split-40-b']);
}, 90_000);
