/**
 * A train tick doesn't wait on main's after_pull build (#2261). The train's fetches queue with the pull of main so
 * they never race it on a ref lock (#2239), but a build that runs for minutes must not hold up every landing and split.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { trainTick } from '../../../../packages/twilight-factory/src/train.ts';
import { fetchRefs } from '../../../../packages/twilight-factory/src/train-refs.ts';
import { afterPullRunning, pullMain } from '../../../../packages/twilight-factory/src/worktrees.ts';
import { fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string, text = `${file}\n`) => {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

const BUILD_SECONDS = 10;

// tf's checkout runs trains and an after_pull that sleeps; origin has one open pull request and a main one commit ahead.
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-during-build-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, '.twilightfactory.toml', `merge = "train"\nafter_pull = "sleep ${BUILD_SECONDS}"\n`);
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-B', 'issue-12', 'origin/main');
  const head = commit(author, 'pr-12.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(dir, 'clone', '-q', origin, checkout);
  git(author, 'checkout', '-q', 'main');
  commit(author, 'main.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  return { origin, checkout, head };
};

const answering = (head: string) =>
  fakeGitHub(({ method, url, body }: Request) => {
    if (url.endsWith('/graphql')) {
      if (String(body?.query).includes('Conflicts')) {
        return { data: { repository: { pullRequests: { nodes: [{ number: 12, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }] } } } };
      }
      return { data: {} };
    }
    if (new URL(url).pathname.endsWith('/pulls')) {
      return method === 'GET'
        ? [
            {
              number: 12,
              node_id: 'PR_12',
              draft: false,
              head: { ref: 'issue-12', sha: head },
              base: { ref: 'main' },
              html_url: `https://github.com/${repo}/pull/12`,
              auto_merge: null,
              labels: [],
            },
          ]
        : { number: 40, node_id: 'PR_40', html_url: `https://github.com/${repo}/pull/40`, draft: false };
    }
    return {};
  });

const until = async (check: () => boolean) => {
  while (!check()) {
    await sleep(20);
  }
};

/**
 * While the pull of main runs its after_pull, a fake build that sleeps, a train tick's fetch finishes within a second
 * and the tick builds the train with the open pull request, all before the build ends.
 */
test('A train tick fetches and builds the train while main is pulled and its after_pull still runs', async () => {
  const { origin, checkout, head } = repos();
  const pulled = pullMain(checkout);
  await until(afterPullRunning);

  const started = Date.now();
  expect(await fetchRefs(checkout, [12])).toEqual(new Set([12]));
  expect(Date.now() - started).toBeLessThan(1000);

  await trainTick({ cwd: checkout, github: answering(head).github, repo });
  expect(afterPullRunning()).toBe(true);
  const train = git(origin, 'rev-parse', 'refs/heads/train');
  git(origin, 'merge-base', '--is-ancestor', head, train);

  expect((await pulled).built).toBe(true);
}, 30_000);
