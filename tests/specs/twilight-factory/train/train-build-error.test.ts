/**
 * A feeder that merges cleanly but whose merge commit git can't write is an error, not a conflict (#1905). tf used to
 * leave it out, push main's head as train, and open nothing, without a word.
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

// tf's checkout signs its commits with a signer that fails, as a loop without the bot's key does.
const repos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-build-error-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-B', 'issue-12', 'origin/main');
  const head = commit(author, 'pr-12.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n');
  git(checkout, 'config', 'commit.gpgsign', 'true');
  git(checkout, 'config', 'gpg.program', 'false');
  git(checkout, 'config', 'gpg.format', 'openpgp');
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

/**
 * A merge that fails for a reason other than a conflict, here a signer that can't sign, must fail loudly with git's
 * reason. Pushing a train without the pull request would hide the problem.
 */
test('A feeder that merges cleanly but whose merge commit git refuses to write fails the tick with git’s reason and pushes no train', async () => {
  const { origin, checkout, head } = repos();
  const github = answering(head);
  const config = async () => ({ merge: 'train' as const });

  await expect(trainTick({ cwd: checkout, github: github.github, repo, config })).rejects.toThrow(/gpg failed to sign/);
  expect(branchHead(origin, 'train')).toBe('');
  expect(github.requests.some(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/pulls'))).toBe(false);
});
