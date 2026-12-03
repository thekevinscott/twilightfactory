import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { expect, onTestFinished } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/conflict-resolver/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const isResolver = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

const worked = /#40\s+🟡\s+Closed by the conflicted pull request/;

// #41's head is branch-41. A repo where its worktree exists, as after a tf restart.
const withHeadWorktree = () => {
  const repo = gitRepo();
  git(repo, 'worktree', 'add', '-q', '-b', 'branch-41', '.worktrees/branch-41', 'origin/main');
  return { repo, worktree: path.join(repo, '.worktrees', 'branch-41') };
};

test('tf starts the conflict resolver in the pull request\'s own worktree, on its head branch', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { cwd } = await startTf(terminal, {
    fixture: 'pr-pane/resolving',
    log: requests.log,
    env: { GH_TOKEN: 'gho_resolver_worktree', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
  });
  await requests.next(isResolver);
  const worktree = path.join(cwd, '.worktrees', 'branch-41');
  expect(git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('branch-41');
  expect(existsSync(path.join(cwd, '.worktrees', 'conflict-41'))).toBe(false);
});

// #41 already has tf's marker at its head, so no resolver starts: the 🟡 on #40 comes from the process alone.
test('After a restart, a process in the worktree of a pull request tf started a resolver on marks the issues it closes as worked on', async ({ terminal }) => {
  const { repo, worktree } = withHeadWorktree();
  const worker = spawn('sleep', ['60'], { cwd: worktree, stdio: 'ignore' });
  onTestFinished(() => { worker.kill(); });
  const { term } = await startTf(terminal, {
    fixture: 'conflict-resolver/at-work',
    cwd: repo,
    env: { GH_TOKEN: 'gho_resolver_at_work', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50', TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(worked)).toBeVisible({ timeout: 15_000 });
}, 30_000);

test('tf leaves the pull request\'s worktree in place once its resolver stops', async ({ terminal }) => {
  const { repo, worktree } = withHeadWorktree();
  const worker = spawn('sleep', ['60'], { cwd: worktree, stdio: 'ignore' });
  onTestFinished(() => { worker.kill(); });
  const { term } = await startTf(terminal, {
    fixture: 'conflict-resolver/at-work',
    cwd: repo,
    env: { GH_TOKEN: 'gho_resolver_stops', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50', TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(worked)).toBeVisible({ timeout: 15_000 });
  worker.kill();
  await expectTerminal(term.getByText(worked)).notToBeVisible({ timeout: 15_000 });
  expect(existsSync(worktree)).toBe(true);
}, 30_000);
