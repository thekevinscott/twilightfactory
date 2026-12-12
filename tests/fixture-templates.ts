import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export interface FixtureTemplates {
  git: string;
  origin: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    fixtureTemplates: FixtureTemplates;
  }
}

// The templates name this repo; each copy rewrites it to the one its test asked for, so one template serves every repo.
export const TEMPLATE_REPO = 'tf-template/tf-template';

export const bareOrigin = (root: string, repo: string) => path.join(root, 'github.com', `${repo}.git`);

// Built once a run in global setup, not once a spec file: building a git repo spawns git five to seven times (#3743).
export const buildTemplates = (root: string): FixtureTemplates => ({
  git: buildGitRepo(path.join(root, 'git')),
  origin: buildOriginRepo(path.join(root, 'origin')),
});

const buildGitRepo = (dir: string) => {
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'protocol.https.allow', 'never');
  git('remote', 'add', 'origin', `https://github.com/${TEMPLATE_REPO}.git`);
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
};

const buildOriginRepo = (root: string) => {
  const origin = bareOrigin(root, TEMPLATE_REPO);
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
