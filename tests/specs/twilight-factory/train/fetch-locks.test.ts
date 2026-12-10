/**
 * The loop's git fetches don't race each other on ref locks (#2239). A train tick fetches main and the fix trains while
 * the loop pulls main in the same checkout; two fetches that update `refs/remotes/origin/main` at once fail with
 * `cannot lock ref`, which showed in the pane as a couldn't-pull-main error.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { fixTrainCurrent } from '../../../../packages/twilight-factory/src/fix-train.ts';
import { fetchRefs } from '../../../../packages/twilight-factory/src/train-refs.ts';
import { pullMain } from '../../../../packages/twilight-factory/src/worktrees.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
};

// An origin with main and a fix train, an author that moves both, and tf's checkout on main tracking origin.
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fetch-locks-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt', 'base\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:refs/heads/train', 'HEAD:refs/heads/train-fix-12');
  git(dir, 'clone', '-q', origin, checkout);
  return { author, checkout };
};

/**
 * Main and a fix train move, then a train tick's fetches and the pull of main run at once, several rounds over. None
 * fails on a ref lock, and the pull never reports that it did not pull main.
 */
test('A train tick fetching while main is pulled never fails on a ref lock', async () => {
  const { author, checkout } = repos();
  const failures: string[] = [];
  for (let round = 0; round < 15; round += 1) {
    commit(author, 'main.txt', `${round}\n`);
    git(author, 'push', '-q', '--force', 'origin', 'HEAD:main', 'HEAD:refs/heads/train', 'HEAD:refs/heads/train-fix-12');
    const results = await Promise.allSettled([fetchRefs(checkout, []), fixTrainCurrent(checkout, 'train-fix-12'), pullMain(checkout)]);
    for (const result of results) {
      if (result.status === 'rejected') {
        failures.push(String((result.reason as { stderr?: string }).stderr ?? result.reason));
      }
    }
    const [, , pulled] = results;
    if (pulled.status === 'fulfilled') {
      failures.push(...(pulled.value as { lines: string[] }).lines.filter(line => line.startsWith('did not pull main')));
    }
  }
  expect(failures).toEqual([]);
});
