/**
 * A fix train's pull request body names the pull requests it is testing now, even when a split writes new members to a
 * branch whose pull request is already open (#2233).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildFixTrain, splitFailedTrain } from '../../../../packages/twilight-factory/src/fix-train.ts';
import { fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
};

// An origin with main and pull/<n>/head refs, and tf's checkout of it.
const repos = (pulls: number[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-fix-train-body-'));
  const origin = path.join(dir, 'origin.git');
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, author);
  commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  for (const number of pulls) {
    git(author, 'checkout', '-q', '-B', `issue-${number}`, 'origin/main');
    commit(author, `pr-${number}.txt`);
    git(author, 'push', '-q', 'origin', `HEAD:refs/pull/${number}/head`);
  }
  git(dir, 'clone', '-q', origin, checkout);
  return checkout;
};

// GitHub where train-fix-12 already has open pull request #40, so opening another on it is refused.
const answering = () =>
  fakeGitHub(({ method, url, body }: Request) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/pulls') && method === 'POST') {
      if (body?.head === 'train-fix-12') {
        return Response.json({ message: 'A pull request already exists for owner:train-fix-12.' }, { status: 422 });
      }
      return { number: 41, node_id: 'PR_41', html_url: `https://github.com/${repo}/pull/41`, draft: false };
    }
    if (pathname.endsWith('/pulls') && method === 'GET') {
      return searchParams.get('head') === 'owner:train-fix-12'
        ? [
            {
              number: 40,
              node_id: 'PR_40',
              draft: false,
              state: 'open',
              merged_at: null,
              head: { ref: 'train-fix-12', sha: 'old' },
              base: { ref: 'main' },
              html_url: `https://github.com/${repo}/pull/40`,
              body: 'A fix train: main with these pull requests, split from a failed train.\n\n- #12\n- #13\n- #14',
            },
          ]
        : [];
    }
    return {};
  });

/**
 * Seen on 2026-12-09: a fix train's pull request named #2145, #2191 and #2193 while its branch held #2145 and #2189,
 * because a split onto a branch with an open pull request never touched its body. A reader of the pull request, or tf's
 * view of it, would blame the wrong pull requests.
 */
test('A split onto a fix train branch whose pull request is open rewrites that body to list the new members', async () => {
  const checkout = repos([12, 13, 14, 15, 18]);
  await buildFixTrain(checkout, [12, 13, 14]);
  const github = answering();
  await splitFailedTrain(checkout, github.github, repo, [12, 15, 18]);
  const updates = github.requests.filter(({ method, url }) => method === 'PATCH' && new URL(url).pathname.endsWith('/pulls/40'));
  expect(updates.map(({ body }) => body?.body)).toEqual(['A fix train: main with these pull requests, split from a failed train.\n\n- #12\n- #15']);
});
