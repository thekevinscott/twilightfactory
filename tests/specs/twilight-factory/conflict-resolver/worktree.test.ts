import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { expect, onTestFinished, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/conflict-resolver/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const isResolver = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

// A repo where a resolver on #41 has its worktree, as after a tf restart.
const withResolverWorktree = () => {
  const repo = gitRepo();
  git(repo, 'worktree', 'add', '-q', '--detach', '.worktrees/conflict-41', 'origin/main');
  return { repo, worktree: path.join(repo, '.worktrees', 'conflict-41') };
};

test('tf starts the conflict resolver in a worktree it makes for the pull request', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { cwd } = await startTf(terminal, {
    fixture: 'pr-pane/resolving',
    log: requests.log,
    env: { GH_TOKEN: 'gho_resolver_worktree', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
  });
  await requests.next(isResolver);
  expect(existsSync(path.join(cwd, '.worktrees', 'conflict-41'))).toBe(true);
});

// #41 already has tf's marker at its head, so no resolver starts: the 🟡 on #40 comes from the process alone.
test('After a restart, a process in a resolver\'s worktree marks the issues its pull request closes as worked on', async ({ terminal }) => {
  const { repo, worktree } = withResolverWorktree();
  const worker = spawn('sleep', ['60'], { cwd: worktree, stdio: 'ignore' });
  onTestFinished(() => { worker.kill(); });
  const { term } = await startTf(terminal, {
    fixture: 'conflict-resolver/at-work',
    cwd: repo,
    env: { GH_TOKEN: 'gho_resolver_at_work', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50', TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+🟡\s+Closed by the conflicted pull request/)).toBeVisible({ timeout: 15_000 });
}, 30_000);

test('tf removes a resolver\'s worktree once no process is at work in it', async ({ terminal }) => {
  const { repo, worktree } = withResolverWorktree();
  await startTf(terminal, {
    fixture: 'conflict-resolver/at-work',
    cwd: repo,
    env: { GH_TOKEN: 'gho_resolver_gone', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50', TF_REFRESH_MS: '200' },
  });
  await vi.waitFor(() => {
    if (existsSync(worktree)) { throw new Error('still there'); }
  }, { timeout: 15_000 });
}, 30_000);
