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

// #1803: a failed train with more than one PR splits into two fix trains, each rebuilt from main with half of its PRs.

const failed: FixTrainInput = { pulls: [12, 15], current: true, run: 'failed' };

test.each<[string, Partial<FixTrainInput>, string]>([
  ['it failed on the current main with more than one pull request', {}, 'SPLIT'],
  ['it failed on the current main with one pull request', { pulls: [12] }, 'CULPRIT'],
  ['it passed on the current main', { run: 'passed' }, 'WAIT'],
  ['its run is in progress on the current main', { run: 'running' }, 'WAIT'],
  ['it has no run yet on the current main', { run: 'none' }, 'WAIT'],
  ['it passed, but behind main', { run: 'passed', current: false }, 'REBUILD'],
  ['it failed, but behind main', { current: false }, 'REBUILD'],
  ['its run is in progress behind main', { run: 'running', current: false }, 'REBUILD'],
])('A fix train: %s', (_, input, state) => {
  expect(fixTrainState({ ...failed, ...input })).toBe(state);
});

test('A failed train splits its pull requests into two halves, whatever their order', () => {
  expect(splitTrain([20, 12, 18, 15])).toEqual([
    [12, 15],
    [18, 20],
  ]);
  expect(splitTrain([18, 12, 15])).toEqual([[12, 15], [18]]);
});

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
