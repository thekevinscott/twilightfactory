/**
 * Under merge = "train", tf's loop runs the train machine, so a tick builds the train and opens its pull request
 * (#1818).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { trainTick } from '../../../../packages/twilight-factory/src/train.ts';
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

// An origin with main and pull/<n>/head refs, as GitHub keeps them, and tf's checkout of it with `merge` set.
const repos = (merge: string, pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-tick-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  const main = commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  const heads = pulls.map(number => {
    git(author, 'checkout', '-q', '-B', `issue-${number}`, 'origin/main');
    const head = commit(author, `pr-${number}.txt`);
    git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${number}/head`);
    return { number, head };
  });
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), `merge = "${merge}"\n`);
  return { origin, checkout, main, heads };
};

const listed = (heads: { number: number; head: string }[]) =>
  heads.map(({ number, head }) => ({
    number,
    node_id: `PR_${number}`,
    draft: false,
    head: { ref: `issue-${number}`, sha: head },
    base: { ref: 'main' },
    html_url: `https://github.com/${repo}/pull/${number}`,
    auto_merge: null,
    labels: [],
  }));

const answering = (heads: { number: number; head: string }[]) =>
  fakeGitHub(({ method, url, body }: Request) => {
    if (url.endsWith('/graphql')) {
      const query = String(body?.query);
      if (query.includes('Conflicts')) {
        return {
          data: { repository: { pullRequests: { nodes: heads.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } },
        };
      }
      return { data: {} };
    }
    if (new URL(url).pathname.endsWith('/pulls')) {
      return method === 'GET' ? listed(heads) : { number: 40, node_id: 'PR_40', html_url: `https://github.com/${repo}/pull/40`, draft: false };
    }
    return {};
  });

/**
 * The train is main plus one merge commit per open pull request, so it tests the batch exactly as it would land. Its
 * own pull request gets auto-merge, since a green train is the only thing that moves main.
 */
test('Under merge = train, one tick with two open pull requests builds train from main with both heads and opens its pull request with auto-merge on', async () => {
  const { origin, checkout, main, heads } = repos('train', [12, 15]);
  const github = answering(heads);
  await trainTick({ cwd: checkout, github: github.github, repo });

  const train = branchHead(origin, 'train');
  expect(train).not.toBe('');
  for (const { head } of heads) {
    expect(isAncestor(origin, head, train)).toBe(true);
  }
  const merges = git(origin, 'rev-list', '--first-parent', '--merges', `${main}..${train}`).split('\n');
  expect(merges).toHaveLength(2);
  expect(merges.map(merge => git(origin, 'rev-parse', `${merge}^2`)).toSorted()).toEqual(heads.map(({ head }) => head).toSorted());
  expect(git(origin, 'rev-list', '--first-parent', '--max-parents=1', train)).toBe(main);

  const opened = github.requests.find(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls'));
  expect(opened?.body).toMatchObject({ head: 'train', base: 'main' });
  const autoMerge = github.requests.find(({ body }) => String(body?.query).includes('EnableAutoMerge'));
  expect(autoMerge?.body?.variables).toEqual({ pullRequestId: 'PR_40', mergeMethod: 'MERGE' });
});

/** Without trains, the train tick must do nothing at all: no branch, and no call to GitHub. */
test('Under merge = main, a tick builds no train and sends nothing', async () => {
  const { origin, checkout, heads } = repos('main', [12, 15]);
  const github = answering(heads);
  await trainTick({ cwd: checkout, github: github.github, repo });
  expect(branchHead(origin, 'train')).toBe('');
  expect(github.requests).toEqual([]);
});
