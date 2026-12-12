/**
 * `tf run` lets after_pull finish before it exits on new code (#1174). Each test runs a copy of tf's build, against a repo whose upstream is a local bare repo one commit ahead.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { copiedRepos } from '../../../fixture-copy.ts';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const pkg = fileURLToPath(new URL('../../../../packages/twilight-factory', import.meta.url));

// tf's build in a folder of the test's own, so after_pull can change tf's code without touching the one other specs run.
const tfCopy = () => {
  const copy = mkdtempSync(path.join(tmpdir(), 'tf-code-'));
  for (const entry of ['.dirsql.toml', 'dist', 'docs', 'package.json']) {
    cpSync(path.join(pkg, entry), path.join(copy, entry), { recursive: true });
  }
  symlinkSync(path.join(pkg, 'node_modules'), path.join(copy, 'node_modules'));
  return copy;
};

// A repo whose main's upstream, a local bare repo, is one commit ahead, so `git pull` works without a network.
const repoBehind = (afterPull: string) => {
  const root = copiedRepos('pull-build:repo-behind', 'tf-pull-build-', buildRepoBehind);
  const repo = path.join(root, 'repo');
  writeFileSync(path.join(repo, '.twilightfactory.toml'), `after_pull = ${JSON.stringify(afterPull)}\n`);
  git(repo, 'add', '.twilightfactory.toml');
  git(repo, 'commit', '-q', '-m', 'config');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const upstream = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'merged upstream');
  git(repo, 'push', '-q', path.join(root, 'upstream.git'), `${upstream}:refs/heads/main`);
  return repo;
};

const buildRepoBehind = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-pull-build-template-'));
  const repo = path.join(root, 'repo');
  const bare = path.join(root, 'upstream.git');
  mkdirSync(repo);
  mkdirSync(bare);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'remote', 'add', 'upstream', bare);
  git(repo, 'config', 'branch.main.remote', 'upstream');
  git(repo, 'config', 'branch.main.merge', 'refs/heads/main');
  return root;
};

/** Exiting mid-build killed after_pull under systemd and left a dist the restarted loop crashed on forever (#1174). The build here writes one file, waits 6s, then writes the next, and tf must log after_pull before its exit line. */
test.skip('tf run waits for after_pull to finish before it exits on its new code', async () => {
  const copy = tfCopy();
  // A build that writes one package, holds still a while, then writes the next.
  const build = `echo '// half' >> ${path.join(copy, 'dist/status-row.js')}; sleep 6; echo '// rest' >> ${path.join(copy, 'dist/core.js')}`;
  const repo = repoBehind(build);
  const requests = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('worktrees/closed', requests.log), GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50', XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn('node', [path.join(copy, 'dist/cli.js'), 'run'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const exited = new Promise<number | null>(resolve => {
    child.on('exit', code => resolve(code));
  });
  expect(await exited).toBe(0);
  const lines = output.split('\n');
  expect(lines.slice(0, lines.indexOf('tf: exiting: its code changed'))).toContain(`notice: ran after_pull: ${build}`);
}, 30_000);
