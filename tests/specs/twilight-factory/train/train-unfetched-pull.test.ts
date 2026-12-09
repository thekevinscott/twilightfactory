/**
 * GitHub can list a pull request a second before its `refs/pull/N/head` exists. tf fetched every head in one git call,
 * so that one missing ref failed the whole train tick and the culprit check with it (#2238).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { trainCulprits, trainTick } from '../../../../packages/twilight-factory/src/train.ts';
import { fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const isAncestor = (cwd: string, ancestor: string, descendant: string) => {
  try {
    git(cwd, 'merge-base', '--is-ancestor', ancestor, descendant);
    return true;
  } catch {
    return false;
  }
};

const branchHead = (cwd: string, branch: string) => {
  try {
    return git(cwd, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`);
  } catch {
    return '';
  }
};

const commit = (cwd: string, file: string) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// Pull request 12's head is on origin; 15's commit exists only in the author's clone, so its ref is missing.
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-unfetched-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-B', 'issue-12', 'origin/main');
  const head12 = commit(author, 'pr-12.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(author, 'checkout', '-q', '-B', 'issue-15', 'origin/main');
  const head15 = commit(author, 'pr-15.txt');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  return {
    origin,
    author,
    checkout,
    heads: [
      { number: 12, head: head12 },
      { number: 15, head: head15 },
    ],
  };
};

const answering = (heads: { number: number; head: string }[]) =>
  fakeGitHub(({ method, url, body }: Request) => {
    if (url.endsWith('/graphql')) {
      if (String(body?.query).includes('Conflicts')) {
        return {
          data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } },
        };
      }
      return { data: {} };
    }
    if (new URL(url).pathname.endsWith('/pulls')) {
      return method === 'GET'
        ? heads.map(({ number, head }) => ({
            number,
            node_id: `PR_${number}`,
            draft: false,
            head: { ref: `issue-${number}`, sha: head },
            base: { ref: 'main' },
            html_url: `https://github.com/${repo}/pull/${number}`,
            auto_merge: null,
            labels: [],
          }))
        : { number: 40, node_id: 'PR_40', html_url: `https://github.com/${repo}/pull/40`, draft: false };
    }
    return {};
  });

/**
 * The tick builds the train from the pull requests it could fetch, the culprit check still runs, and the pull request
 * whose ref was missing rides the next tick once its ref exists.
 */
test('A pull request whose head ref does not exist yet is left for the next tick, and the train and culprit check still run', async () => {
  const { origin, author, checkout, heads } = repos();
  const [pr12, pr15] = heads;
  if (pr12 === undefined || pr15 === undefined) {
    throw new Error('two heads expected');
  }
  const github = answering(heads);
  const config = async () => ({ merge: 'train' as const });

  await trainTick({ cwd: checkout, github: github.github, repo, config });
  const first = branchHead(origin, 'train');
  expect(first).not.toBe('');
  expect(isAncestor(origin, pr12.head, first)).toBe(true);
  expect(isAncestor(author, pr15.head, first)).toBe(false);
  await expect(trainCulprits({ cwd: checkout, github: github.github, repo })).resolves.toEqual(new Map());

  git(author, 'push', '-q', 'origin', `${pr15.head}:refs/pull/15/head`);
  await trainTick({ cwd: checkout, github: github.github, repo, config });
  const second = branchHead(origin, 'train');
  expect(isAncestor(origin, pr12.head, second)).toBe(true);
  expect(isAncestor(origin, pr15.head, second)).toBe(true);
});
