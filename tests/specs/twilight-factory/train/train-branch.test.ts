import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, commitChange, fakeGitHub, git, repo, type Request } from '../implementors/fakes.ts';

// #1727: with `merge = "train"`, tf merges every open pull request into one train branch cut from main, oldest first,
// and turns on auto-merge for none of them.

const branch = (cwd: string, name: string) => {
  git(cwd, 'checkout', '-q', '-b', name, 'main');
  commitChange(cwd, '-m', `Work on ${name}`);
  git(cwd, 'push', '-q', 'origin', name);
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  return sha;
};

const pull = (number: number, head: string, sha: string) => ({
  number,
  node_id: `PR_${number}`,
  head: { ref: head, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/owner/name/pull/${number}`,
  draft: false,
  auto_merge: null,
  labels: [],
});

test('With merge = "train" and two open pull requests, tf cuts train/1 from main with both heads merged in, oldest first', async () => {
  const { cwd, origin } = checkout();
  git(cwd, 'config', 'user.name', 'tf');
  git(cwd, 'config', 'user.email', 'tf@example.com');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), 'merge = "train"\n');
  const main = git(cwd, 'rev-parse', 'main');
  const older = branch(cwd, 'issue-1');
  const newer = branch(cwd, 'issue-2');
  // GitHub lists open pull requests newest first.
  const fake = fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls')) { return [pull(42, 'issue-2', newer), pull(41, 'issue-1', older)]; }
    if (pathname.endsWith('/comments')) { return []; }
    return {};
  });
  await tickPullRequests({ github: fake.github, repo, cwd }, (_number, error) => { throw error; });
  expect(git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/train')).toBe('train/1');
  expect(git(origin, 'rev-parse', 'train/1^1^1', 'train/1^1^2', 'train/1^2').split('\n')).toEqual([main, older, newer]);
  const enabled = fake.requests.filter(({ url, body }) => url.endsWith('/graphql') && String(body?.query).includes('enablePullRequestAutoMerge'));
  expect(enabled).toEqual([]);
});
