/**
 * tf reloading its own code inside a running session, so a merged change to tf takes effect without a restart (#464). Each spec runs
 * a copy of tf's build, so its edits don't touch the one other specs run.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { copiedRepos } from '../../../fixture-copy.ts';
import { test } from 'curtaincall/vitest';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// Any quote style, since the build keeps the source's (#1888).
const rebuild = String.raw`s/\(.dim., .\)release\(.)\)/\1rebuilt\2/`;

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
  const root = copiedRepos('hot-reload:repo-behind', 'tf-hot-reload-', buildRepoBehind);
  const repo = path.join(root, 'repo');
  writeFileSync(path.join(repo, '.twilightfactory.toml'), `after_pull = ${JSON.stringify(afterPull)}\n`);
  git(repo, 'add', '.twilightfactory.toml');
  git(repo, 'commit', '-q', '-m', 'config');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const upstream = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'merged upstream');
  git(repo, 'push', '-q', path.join(root, 'upstream.git'), `${upstream}:refs/heads/main`);
  return { repo, sha: git(repo, 'rev-parse', '--short', upstream) };
};

const buildRepoBehind = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-hot-reload-template-'));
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

/**
 * tf pulls `main`, after_pull rewrites its build, and the same session shows the new code. The chat from before the reload is still
 * there.
 */
test.skip('It runs its new code in the same session once after_pull rebuilds it', async ({ terminal }) => {
  const copy = tfCopy();
  // The rebuild: the status row's release button gets a new word.
  const { repo, sha } = repoBehind(`sed -i '${rebuild}' ${path.join(copy, 'dist/status-row.js')}`);
  const command = ['env', '-C', repo, 'node', path.join(copy, 'dist/cli.js'), 'pi'].join(' ');
  const term = terminal(command, { cols: 160, env: { ...proxyEnv('hot-reload/quiet'), GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50' } });
  await waitForStatus(term, 'tf: reloading: its code changed');
  await waitForStatus(term, /\srebuilt\s*$/);
  // The chat from before the reload is still there.
  await expectTerminal(term.getByText(`tf: pulled main to ${sha}`)).toBeVisible();
});

/** A local rebuild, as when the code is edited in the checkout tf runs from to preview a change, also reloads tf (#501). */
test.skip('It runs its new code in the same session once its build changes without a pull', async ({ terminal }) => {
  const copy = tfCopy();
  const command = ['env', '-C', gitRepo(), 'node', path.join(copy, 'dist/cli.js'), 'pi'].join(' ');
  const term = terminal(command, { cols: 160, env: { ...proxyEnv('hot-reload/quiet'), GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50' } });
  await waitForStatus(term, /\srelease(?: due)?\s*$/);
  // A local rebuild, as when the code is edited in the checkout tf runs from to preview a change (#501).
  execFileSync('sed', ['-i', rebuild, path.join(copy, 'dist/status-row.js')]);
  await waitForStatus(term, 'tf: reloading: its code changed');
  await waitForStatus(term, /\srebuilt\s*$/);
});
