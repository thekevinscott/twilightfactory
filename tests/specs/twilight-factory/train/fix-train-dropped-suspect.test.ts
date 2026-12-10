/**
 * A suspect that a fix-train rebuild leaves out, because it conflicts with the new main, stays off the regular train
 * until its agent pushes (#2234). It extends #1804, which kept a suspect out only while its commits sat in a fix train.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildFixTrain } from '../../../../packages/twilight-factory/src/fix-train.ts';
import { regularTrainPulls } from '../../../../packages/twilight-factory/src/train-suspects.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// As tf's loop fetches before it picks riders: main, the fix trains and each pull request's head.
const fetchPulls = (cwd: string) => git(cwd, 'fetch', '-q', 'origin', 'refs/pull/12/head', 'refs/pull/15/head', '+refs/heads/*:refs/remotes/origin/*');

// An origin whose pull request 12 edits shared.txt and 15 adds its own file, and tf's checkout of it.
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-dropped-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'shared.txt', 'base\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-B', 'pr-12', 'origin/main');
  const twelve = commit(author, 'shared.txt', 'twelve\n');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(author, 'checkout', '-q', '-B', 'pr-15', 'origin/main');
  const fifteen = commit(author, 'pr-15.txt', 'fifteen\n');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/15/head');
  git(dir, 'clone', '-q', origin, checkout);
  return { author, checkout, twelve, fifteen };
};

/**
 * Seen 2026-12-09: two suspects dropped from a rebuilt fix train rode the next regular train before their agents had
 * merged main in, and two trains failed with both aboard. A dropped suspect has no verdict yet, so it must wait for its
 * agent's push; once that push lands, it rides.
 */
test('A suspect left out of a fix-train rebuild for conflicting stays off the regular train until its agent pushes', async () => {
  const { author, checkout, twelve, fifteen } = repos();
  await buildFixTrain(checkout, [12, 15]);
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  commit(author, 'shared.txt', 'main\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  await buildFixTrain(checkout, [12, 15]);
  fetchPulls(checkout);
  expect(
    await regularTrainPulls(checkout, [
      { number: 12, head: twelve },
      { number: 15, head: fifteen },
    ]),
  ).toEqual([]);

  git(author, 'checkout', '-q', 'pr-12');
  git(author, 'fetch', '-q', 'origin');
  try {
    git(author, 'merge', '-q', 'origin/main');
  } catch {
    commit(author, 'shared.txt', 'twelve and main\n');
  }
  const pushed = git(author, 'rev-parse', 'HEAD');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  fetchPulls(checkout);
  expect(
    await regularTrainPulls(checkout, [
      { number: 12, head: pushed },
      { number: 15, head: fifteen },
    ]),
  ).toEqual([12]);
});

/**
 * A rebuild that leaves a suspect out writes no record of it on the fix train (#2270). The regular train derives the
 * dropped suspect from git instead, so no bookkeeping commit lands on main with the fix train.
 */
test('A fix-train rebuild that leaves a suspect out adds no commit beyond its merges', async () => {
  const { author, checkout } = repos();
  await buildFixTrain(checkout, [12, 15]);
  git(author, 'checkout', '-q', '-B', 'main', 'origin/main');
  commit(author, 'shared.txt', 'main\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  await buildFixTrain(checkout, [12, 15]);
  fetchPulls(checkout);
  expect(git(checkout, 'log', '--format=%s', '--first-parent', 'origin/train-fix-12', '--not', 'origin/main').split('\n')).toEqual([
    'Fix train: pull request #15',
  ]);
});
