import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// Nothing changed in the worktree since 2020: its last commit and its index are that old.
const untouchedSince2020 = (repo: string) => {
  const worktree = path.join(repo, '.worktrees', 'red-7');
  const old = new Date('2020-01-01T00:00:00Z');
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', 'commit', '-q', '--allow-empty', '-m', 'old'], {
    cwd: worktree,
    env: { ...process.env, GIT_COMMITTER_DATE: old.toISOString(), GIT_AUTHOR_DATE: old.toISOString() },
  });
  utimesSync(path.join(repo, '.git', 'worktrees', 'red-7', 'index'), old, old);
};

const isFixer = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

// A repo where the fixer for failed run 7 has its worktree, with a process at work in it, as after a tf restart.
const pickedUp = () => {
  const repo = gitRepo();
  git(repo, 'worktree', 'add', '-q', '.worktrees/red-7', '-b', 'red-7', 'origin/main');
  const worker = spawn('sleep', ['60'], { cwd: path.join(repo, '.worktrees', 'red-7'), stdio: 'ignore' });
  onTestFinished(() => { worker.kill(); });
  return { repo, worker };
};

// A fixer's first LLM request comes about two seconds after tf starts it, so a check that none starts waits longer than that.
const fixerTurnsAfter = async (log: string, ms: number) => {
  await new Promise(resolve => {
    setTimeout(resolve, ms);
  });
  return requestLog(log).filter(isFixer);
};

test('tf starts the red fixer in a worktree it makes for the failed run, on a branch named for it', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { cwd } = await startTf(terminal, {
    fixture: 'red-fixer/red',
    log: requests.log,
    env: { GH_TOKEN: 'gho_red_worktree', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  await requests.next(isFixer);
  const worktree = path.join(cwd, '.worktrees', 'red-7');
  expect(existsSync(worktree)).toBe(true);
  expect(git(worktree, 'branch', '--show-current')).toBe('red-7');
});

test('A process at work in the fixer\'s worktree keeps tf from starting another fixer', async ({ terminal }) => {
  const { repo } = pickedUp();
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/red',
    log: requests.log,
    cwd: repo,
    env: { GH_TOKEN: 'gho_red_picked_up', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  expect(await fixerTurnsAfter(requests.log, 6000)).toHaveLength(0);
}, 30_000);

test('tf stops a process in the fixer\'s worktree that changed nothing for TF_HUNG_MS, and starts a new fixer', async ({ terminal }) => {
  const { repo, worker } = pickedUp();
  untouchedSince2020(repo);
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/red',
    log: requests.log,
    cwd: repo,
    env: { GH_TOKEN: 'gho_red_hung', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200', TF_HUNG_MS: '60000' },
  });
  await vi.waitFor(() => {
    if (worker.exitCode === null && worker.signalCode === null) { throw new Error('still running'); }
  }, { timeout: 15_000 });
  await requests.next(isFixer);
}, 45_000);

// The three resumes are counted from tf's own comments on the red issue, so a restart does not grant three more (#315).
test('With three resumes already on the red issue, tf asks Kevin there instead of starting a fixer', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/resumed-thrice',
    log: requests.log,
    env: { GH_TOKEN: 'gho_resumed_thrice', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  const comment = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/issues/40/comments'));
  expect(JSON.parse(comment.body).body).toContain('<!-- tf:asked -->');
  expect(JSON.parse(comment.body).body).toContain('Kevin');
  expect(await fixerTurnsAfter(requests.log, 6000)).toHaveLength(0);
}, 30_000);
