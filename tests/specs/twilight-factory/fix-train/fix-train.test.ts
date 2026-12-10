/**
 * A failed train with more than one pull request splits into two fix trains, each rebuilt from main with half of its
 * pull requests (#1803).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  buildFixTrain,
  type FixTrainInput,
  fixTrainBranch,
  fixTrainCurrent,
  fixTrainMembers,
  fixTrainState,
  splitTrain,
} from '../../../../packages/twilight-factory/src/fix-train.ts';

const failed: FixTrainInput = { pulls: [12, 15], current: true, conflicting: false, run: 'failed', answered: false };

/**
 * The fix-train machine's states. A fix train is rebuilt on main only when it conflicts with main, once its run has
 * ended; main moving alone rebuilds nothing, so a green one lands though behind main (#2462). A failed one splits, or
 * names its culprit when only one pull request is left. A failed one of one pull request stays the culprit behind main
 * until its agent answers the run, and is then rebuilt on the newer main, so a failed run is never retried (#2231).
 * A rebuild or a split starts a train run, so either waits while the runners are full (#2330).
 */
test.each<[string, Partial<FixTrainInput>, string]>([
  ['it failed on the current main with more than one pull request', {}, 'SPLIT'],
  ['it failed on the current main with one pull request', { pulls: [12] }, 'CULPRIT'],
  ['it passed on the current main', { run: 'passed' }, 'WAIT'],
  ['its run is in progress on the current main', { run: 'running' }, 'WAIT'],
  ['it has no run yet on the current main', { run: 'none' }, 'WAIT'],
  ['it passed, but behind main (#2462)', { run: 'passed', current: false }, 'WAIT'],
  ['it failed with more than one pull request, behind main (#2462)', { current: false }, 'SPLIT'],
  ['it passed, but conflicts with main (#2462)', { run: 'passed', conflicting: true }, 'REBUILD'],
  ['it failed with more than one pull request and conflicts with main (#2462)', { conflicting: true }, 'REBUILD'],
  ['its run is in progress and it conflicts with main', { run: 'running', conflicting: true }, 'WAIT'],
  ['it failed with one pull request, then main moved', { pulls: [12], current: false }, 'CULPRIT'],
  ['it failed with one pull request whose agent answered, then main moved', { pulls: [12], current: false, answered: true }, 'REBUILD'],
  ['it failed with one pull request whose agent answered on the current main', { pulls: [12], answered: true }, 'CULPRIT'],
  ['its run is in progress behind main', { run: 'running', current: false }, 'WAIT'],
  ['it conflicts with main while the runners are full (#2330)', { conflicting: true, runnersFull: true }, 'WAIT'],
  ['it failed with more than one pull request while the runners are full (#2330)', { runnersFull: true }, 'WAIT'],
  ['it failed with one pull request while the runners are full (#2330)', { pulls: [12], runnersFull: true }, 'CULPRIT'],
])('A fix train: %s', (_, input, state) => {
  expect(fixTrainState({ ...failed, ...input })).toBe(state);
});

/** Halves are taken from the sorted numbers, so the same set of pull requests always splits the same way. */
test('A failed train splits its pull requests into two halves, whatever their order', () => {
  expect(splitTrain([20, 12, 18, 15])).toEqual([
    [12, 15],
    [18, 20],
  ]);
  expect(splitTrain([18, 12, 15])).toEqual([[12, 15], [18]]);
});

/**
 * The branch name comes from the lowest pull request, so it is stable across rebuilds and tells tf which fix train is
 * which.
 */
test("A fix train's branch is train-fix- and its lowest pull request", () => {
  expect(fixTrainBranch([20, 18])).toBe('train-fix-18');
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// An origin with main and pull/<n>/head refs, as GitHub keeps them, each branched from main, and tf's checkout of it.
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt', 'base\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const heads = pulls.map(number => {
    git(author, 'checkout', '-q', '-B', `pr-${number}`, 'origin/main');
    const head = commit(author, `pr-${number}.txt`, `${number}\n`);
    git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${number}/head`);
    return { number, head };
  });
  git(dir, 'clone', '-q', origin, checkout);
  return { origin, author, checkout, heads };
};

/**
 * tf stores no state, so a fix train's members are read back from the merges on its branch. Each half lands on its own
 * branch.
 */
test("A fix train is main with its pull requests' heads merged in, and its members are read back from its branch", async () => {
  const { checkout, heads } = repos([12, 15, 18, 20]);
  const [first, second] = splitTrain(heads.map(({ number }) => number));
  const branch = await buildFixTrain(checkout, first);
  expect(branch).toBe('train-fix-12');
  expect(git(checkout, 'ls-remote', 'origin', 'refs/heads/train-fix-*')).toContain('refs/heads/train-fix-12');
  await buildFixTrain(checkout, second);
  expect(await fixTrainMembers(checkout, 'train-fix-12', heads)).toEqual([12, 15]);
  expect(await fixTrainMembers(checkout, 'train-fix-18', heads)).toEqual([18, 20]);
  expect(await fixTrainCurrent(checkout, 'train-fix-12')).toBe(true);
});

/** Once main moves, a fix train goes stale and is rebuilt on the new main with the same members it had. */
test('A fix train behind main is no longer current, and its rebuild is, with the same members', async () => {
  const { checkout, author, heads } = repos([12, 15]);
  await buildFixTrain(checkout, [12, 15]);
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  commit(author, 'later.txt', 'later\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  expect(await fixTrainCurrent(checkout, 'train-fix-12')).toBe(false);
  const members = await fixTrainMembers(checkout, 'train-fix-12', heads);
  await buildFixTrain(checkout, members);
  expect(await fixTrainCurrent(checkout, 'train-fix-12')).toBe(true);
  expect(await fixTrainMembers(checkout, 'train-fix-12', heads)).toEqual([12, 15]);
});
