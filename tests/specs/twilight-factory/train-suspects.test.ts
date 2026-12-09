/**
 * Which pull requests ride the regular train while a fix train is testing some of them (#1804). Fix trains are found from git refs,
 * so tf stores nothing.
 */
import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { regularTrainPulls } from '../../../packages/twilight-factory/src/train-suspects.ts';

const run = promisify(execFile);

const git = async (cwd: string, ...args: string[]) => (await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })).stdout.trim();

const commit = (cwd: string, message: string) => git(cwd, 'commit', '-q', '--allow-empty', '-m', message);
const head = (cwd: string) => git(cwd, 'rev-parse', 'HEAD');

// origin/main, two pull request heads, and a fix train holding pull request 1.
const repo = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tf-train-suspects-'));
  await git(dir, 'init', '-q', '-b', 'main');
  await commit(dir, 'base');
  await git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  await git(dir, 'checkout', '-q', '-b', 'pr-1', 'main');
  await commit(dir, 'one');
  const one = await head(dir);
  await git(dir, 'checkout', '-q', '-b', 'pr-2', 'main');
  await commit(dir, 'two');
  const two = await head(dir);
  await git(dir, 'checkout', '-q', '-b', 'fix', 'main');
  await git(dir, 'merge', '-q', '--no-ff', '-m', 'Fix train: #1', 'pr-1');
  await git(dir, 'update-ref', 'refs/remotes/origin/train-fix-7', 'HEAD');
  return { dir, one, two };
};

/** A pull request already in an open fix train stays off the regular train, so one suspect isn't tested in two batches. */
test('It leaves a pull request in an open fix train out of the regular train', async () => {
  const { dir, one, two } = await repo();
  expect(
    await regularTrainPulls(dir, [
      { number: 1, head: one },
      { number: 2, head: two },
    ]),
  ).toEqual([2]);
});

/** A new push to a suspect doesn't free it while its fix train is still open. */
test('It keeps a pushed-to suspect out while its fix train is open', async () => {
  const { dir, two } = await repo();
  await git(dir, 'checkout', '-q', 'pr-1');
  await commit(dir, 'one, again');
  const pushed = await head(dir);
  expect(
    await regularTrainPulls(dir, [
      { number: 1, head: pushed },
      { number: 2, head: two },
    ]),
  ).toEqual([2]);
});

/** Once the fix train's ref is gone, the suspect's new commits join the regular train. */
test("It lets a suspect's new commits ride the regular train once its fix train resolves", async () => {
  const { dir, two } = await repo();
  await git(dir, 'checkout', '-q', 'pr-1');
  await commit(dir, 'one, again');
  const pushed = await head(dir);
  await git(dir, 'update-ref', '-d', 'refs/remotes/origin/train-fix-7');
  expect(
    await regularTrainPulls(dir, [
      { number: 1, head: pushed },
      { number: 2, head: two },
    ]),
  ).toEqual([1, 2]);
});

/** A fix train that landed on `main` no longer holds its pull requests back. */
test("It lets a pull request ride once its fix train's commits land on main", async () => {
  const { dir, two } = await repo();
  await git(dir, 'update-ref', 'refs/remotes/origin/main', 'refs/remotes/origin/train-fix-7');
  await git(dir, 'checkout', '-q', 'pr-1');
  await commit(dir, 'one, after the split');
  const pushed = await head(dir);
  expect(
    await regularTrainPulls(dir, [
      { number: 1, head: pushed },
      { number: 2, head: two },
    ]),
  ).toEqual([1, 2]);
});
