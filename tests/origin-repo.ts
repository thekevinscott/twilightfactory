import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copied } from './fixture-copy.ts';

// A repo whose origin is a bare repo of the test's own, for specs that watch tf push, as trains do (#2376). The origin's
// path ends in github.com/<repo>.git, so tf reads the same repo name from it as from GitHub's URL.
export const originRepo = (repo = 'thekevinscott/twilightfactory') => {
  const { template, dir } = copied(`origin:${repo}`, 'tf-origin-', () => buildOriginRepo(repo));
  const origin = path.join(dir, 'github.com', `${repo}.git`);
  const cwd = path.join(dir, 'checkout');
  // The copy's origin is its own bare repo, never the template's.
  const config = path.join(cwd, '.git', 'config');
  writeFileSync(config, readFileSync(config, 'utf8').replaceAll(path.join(template, 'github.com'), path.join(dir, 'github.com')));
  return { cwd, origin };
};

const buildOriginRepo = (repo: string) => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-origin-template-'));
  const origin = path.join(root, 'github.com', `${repo}.git`);
  const cwd = path.join(root, 'checkout');
  mkdirSync(origin, { recursive: true });
  mkdirSync(cwd);
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'remote', 'add', 'origin', origin);
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(cwd, 'push', '-q', 'origin', 'HEAD:main');
  git(cwd, 'fetch', '-q', 'origin');
  return root;
};
