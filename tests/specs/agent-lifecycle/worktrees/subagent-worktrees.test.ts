/**
 * Worktrees of an issue agent's own subagents (#1654). A subagent works in `.worktrees/issue-<N>-<suffix>`, branched
 * from its parent's `issue-<N>`, and the parent merges it back. tf must leave the subagent's worktree alone while the
 * parent works. The spec runs tf on a repo whose origin refs are set by hand, as after a fetch (#2370).
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished } from 'vitest';
import { copiedRepos } from '../../../fixture-copy.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// issue-12 pushed with a commit main lacks, and issue-12-a branched from it with a commit of its own. The parent's
// worktree is left out, so the subagent's is the one line the sweep can show.
const repoWithSubagent = () => {
  const repo = copiedRepos('subagent-worktrees.test:issue-12-a', 'tf-subagent-', buildRepoWithSubagent);
  return { repo, subagent: path.join(repo, '.worktrees', 'issue-12-a') };
};

const buildRepoWithSubagent = () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-subagent-template-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const parent = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'parent');
  git(repo, 'branch', 'issue-12', parent);
  git(repo, 'update-ref', 'refs/remotes/origin/issue-12', parent);
  git(repo, 'worktree', 'add', '-q', '.worktrees/issue-12-a', '-b', 'issue-12-a', 'issue-12');
  const subagent = path.join(repo, '.worktrees', 'issue-12-a');
  git(subagent, 'commit', '-q', '--allow-empty', '-m', 'subagent');
  return repo;
};

const startIn = async (terminal: Parameters<typeof startTf>[0], repo: string, fixture: string) =>
  (await startTf(terminal, { fixture, cwd: repo, cols: 160, env: { GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50', TF_HUNG_MS: '1' } })).term;

// `tf run` on the repo, with what it has printed so far. The pane's notices scroll off under the fixture's warnings.
const runIn = async (repo: string, fixture: string) => {
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: 'gho_worktrees', TF_HUNG_MS: '1', XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return () => output;
};

/** The parent may still merge the subagent's work, so removing it early would lose commits. */
test.skip("The sweep leaves a subagent's worktree alone while its parent's pull request is open", async ({ terminal }) => {
  const { repo, subagent } = repoWithSubagent();
  // `old` is pushed and in main, so its line shows the sweep has run.
  git(repo, 'worktree', 'add', '-q', '.worktrees/old', '-b', 'old', 'origin/main');
  git(path.join(repo, '.worktrees/old'), 'commit', '-q', '--allow-empty', '-m', 'old');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'old');
  git(repo, 'update-ref', 'refs/remotes/origin/old', 'old');
  await waitForStatus(await startIn(terminal, repo, 'worktrees/none'), 'old merged into main: removed .worktrees/old and branch old');
  expect(existsSync(subagent)).toBe(true);
  expect(git(repo, 'branch', '--list', 'issue-12-a')).not.toBe('');
});

/** The parent merged the subagent's branch back and its PR merged, so nothing is lost by removing it. */
test.skip("Once the parent's pull request merges, the sweep removes a subagent worktree the parent merged back", async () => {
  const { repo, subagent } = repoWithSubagent();
  const merged = git(repo, 'commit-tree', 'issue-12^{tree}', '-p', 'issue-12', '-p', 'issue-12-a', '-m', 'merge issue-12-a');
  git(repo, 'update-ref', 'refs/remotes/origin/issue-12', merged);
  const output = await runIn(repo, 'worktrees/subagent-merged');
  await expect.poll(output, { timeout: 30_000 }).toContain('#50 merged: removed .worktrees/issue-12-a and branch issue-12-a');
  expect(existsSync(subagent)).toBe(false);
  expect(git(repo, 'branch', '--list', 'issue-12-a')).toBe('');
});

/** The subagent's commits never reached the parent, so the sweep keeps them and says why. */
test.skip('Once the parent closes, the sweep keeps a subagent worktree whose commits the parent never merged back', async () => {
  const { repo, subagent } = repoWithSubagent();
  const output = await runIn(repo, 'worktrees/subagent-merged');
  await expect.poll(output, { timeout: 30_000 }).toContain('#50 merged: kept .worktrees/issue-12-a: unpushed commits');
  expect(existsSync(subagent)).toBe(true);
});
