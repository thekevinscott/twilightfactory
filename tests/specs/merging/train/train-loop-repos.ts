import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copiedRepos } from '../../../fixture-copy.ts';

// The bare origin, author and tf checkout the train specs drive (#2370).

export const repo = 'thekevinscott/twilightfactory';

export const gitIn = (cwd: string, env: NodeJS.ProcessEnv, args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

export const git = (cwd: string, ...args: string[]) => gitIn(cwd, process.env, args);

export const commit = (cwd: string, file: string) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', file);
  return git(cwd, 'rev-parse', 'HEAD');
};

// Pushes a pull request's head as GitHub keeps it, and as its branch for an agent's worktree.
export const pushPull = (author: string, number: number, head: string) => {
  git(author, 'push', '-q', '--force', 'origin', `${head}:refs/pull/${number}/head`, `${head}:refs/heads/issue-${number}`);
};

const built = new Map<string, { main: string; heads: Record<number, string> }>();

// A bare origin and an author repo with main and one branch per pull request, in `root`.
const buildOrigin = (root: string, pulls: number[]) => {
  const origin = path.join(root, 'github.com', `${repo}.git`);
  const author = path.join(root, 'author');
  mkdirSync(origin, { recursive: true });
  mkdirSync(author);
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(author, 'init', '-q', '-b', 'main');
  git(author, 'remote', 'add', 'origin', origin);
  const main = commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const heads: Record<number, string> = {};
  for (const number of pulls) {
    git(author, 'checkout', '-q', '-B', `issue-${number}`, main);
    heads[number] = commit(author, `pull-${number}.txt`);
    pushPull(author, number, heads[number]);
  }
  git(author, 'checkout', '-q', 'main');
  return { origin, author, main, heads };
};

const cloneCheckout = (root: string, origin: string, checkout: string) => {
  git(root, 'clone', '-q', origin, checkout);
  git(checkout, 'config', 'commit.gpgsign', 'false');
};

const buildRepos = (key: string, pulls: number[], merge: string) => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-train-template-'));
  const { origin, main, heads } = buildOrigin(root, pulls);
  const checkout = path.join(root, 'checkout');
  cloneCheckout(root, origin, checkout);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), `merge = "${merge}"\n`);
  built.set(key, { main, heads });
  return root;
};

// A checkout a shared loop already runs in, brought to origin as a fresh clone would be: tf's worktrees, branches and
// files from the last test go (#3669).
const resetCheckout = (checkout: string) => {
  git(checkout, 'fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*');
  git(checkout, 'checkout', '-q', '-f', '-B', 'main', 'origin/main');
  git(checkout, 'clean', '-qffdx');
  git(checkout, 'worktree', 'prune');
  for (const branch of git(checkout, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')) {
    if (branch !== 'main') {
      git(checkout, 'branch', '-q', '-D', branch);
    }
  }
};

// Origin and author rebuilt in a root a shared loop runs in; its checkout, where the loop runs, is kept and reset.
const reposIn = (root: string, pulls: number[], merge: string) => {
  rmSync(path.join(root, 'github.com'), { recursive: true, force: true });
  rmSync(path.join(root, 'author'), { recursive: true, force: true });
  const { origin, author, main, heads } = buildOrigin(root, pulls);
  const checkout = path.join(root, 'checkout');
  if (existsSync(checkout)) {
    resetCheckout(checkout);
  } else {
    cloneCheckout(root, origin, checkout);
  }
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), `merge = "${merge}"\n`);
  return { root, origin, author, checkout, main, heads };
};

// origin's path ends in github.com/<repo>.git, so tf reads its repo from the remote as it does from GitHub's. Specs that
// age the heads set GIT_COMMITTER_DATE, so whether it is set is part of the template's key. In `root` when given,
// rebuilt there, as for a loop shared by a file's tests (#3669).
export const repos = (pulls: number[], merge = 'train', shared?: string) => {
  if (shared !== undefined) {
    return reposIn(shared, pulls, merge);
  }
  const key = `train-loop:${merge}:${pulls.join(',')}:${process.env.GIT_COMMITTER_DATE === undefined ? 'now' : 'aged'}`;
  const root = copiedRepos(key, 'tf-train-', () => buildRepos(key, pulls, merge));
  const { main, heads } = built.get(key) ?? { main: '', heads: {} };
  const origin = path.join(root, 'github.com', `${repo}.git`);
  return { root, origin, author: path.join(root, 'author'), checkout: path.join(root, 'checkout'), main, heads: { ...heads } };
};
