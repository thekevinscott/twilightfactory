import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { processesIn, serially, worktrees } from './worktrees.js';

// tf's own reads must not refresh the index, since its mtime counts as the agent's activity.
const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)('git', ['--no-optional-locks', ...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();

const MINUTE = 60_000;

// An agent whose worktree changed nothing for this long is taken for dead or stuck.
export const hungMs = () => Number(process.env.TF_HUNG_MS) || 20 * MINUTE;

// A checkout's toplevel never moves, and the loop asked for it once per closed pull request a tick: each git start
// blocks the loop's thread longer the more memory it holds (#3697).
const toplevels = new Map<string, Promise<string>>();

const toplevel = (cwd: string) => {
  let found = toplevels.get(cwd);
  if (!found) {
    found = git(cwd, 'rev-parse', '--show-toplevel');
    toplevels.set(cwd, found);
    found.catch(() => toplevels.delete(cwd));
  }
  return found;
};

export const worktreesDir = async (cwd: string) => path.join(await toplevel(cwd), '.worktrees');

export const agentWorktree = async (cwd: string, branch: string) => path.join(await worktreesDir(cwd), branch);

// Every worktree for issue N, whoever makes it, is .worktrees/issue-<N> on this branch: tf and the mod find the issue's
// agent and pull request by it (#701).
export const issueBranch = (issue: number) => `issue-${issue}`;

// A scheduled agent in agents/<name>/ works on agent-<name> (#1125).
export const SCHEDULED_BRANCH_PREFIX = 'agent-';

export const scheduledBranch = (name: string) => `${SCHEDULED_BRANCH_PREFIX}${name}`;

const BRANCH = /^issue-(?<issue>\d+)$/;

// The issue an issue-<N> branch is for.
export const branchIssue = (branch: string | undefined) => Number(branch?.match(BRANCH)?.groups?.issue) || undefined;

// An issue has an agent while tf's worktree issue-<N> exists, so a restart picks every one of them up again.
export const agentIssues = async (cwd: string) => {
  const found: { issue: number; dir: string }[] = [];
  const all = await worktrees(cwd);
  for (const { path: dir, branch } of all) {
    const issue = branchIssue(branch);
    if (issue && dir === (await agentWorktree(cwd, issueBranch(issue)))) {
      found.push({ issue, dir });
    }
  }
  return found;
};

// Commits on the worktree's branch that origin/<from> lacks; none when git can't tell.
export const commitsAhead = (dir: string, from = 'main') => git(dir, 'rev-list', '--count', `origin/${from}..HEAD`).then(Number, () => 0);

const branchExists = (cwd: string, branch: string) =>
  git(cwd, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`).then(
    () => true,
    () => false,
  );

// From a fresh origin/<from>, or `start`, a commit on it; an offline fetch leaves the last one fetched. True when this call made it.
export const ensureWorktree = async (cwd: string, dir: string, branch: string, from = 'main', start?: string) => {
  if (existsSync(dir)) {
    return false;
  }
  await git(cwd, 'fetch', '-q', 'origin', from).catch(() => undefined);
  // git's lock on .git/config fails rather than waits, so worktrees made at once left a branch with no upstream (#1748).
  return serially(async () => {
    if (existsSync(dir)) {
      return false;
    }
    if (await branchExists(cwd, branch)) {
      await git(cwd, 'worktree', 'add', '-q', dir, branch);
      return true;
    }
    await git(cwd, 'worktree', 'add', '-q', '--no-track', dir, '-b', branch, start ?? `origin/${from}`);
    await underConfigLock(() => git(cwd, 'branch', '-q', `--set-upstream-to=origin/${from}`, branch));
    return true;
  });
};

const LOCKED = /could not lock config file/;

// Another process, such as the mod or an agent's git, can hold .git/config's lock, and git fails rather than waits (#1815).
const underConfigLock = async <T>(write: () => Promise<T>, tries = 50): Promise<T> => {
  try {
    return await write();
  } catch (error) {
    if (tries <= 1 || !LOCKED.test(String((error as { stderr?: string }).stderr))) {
      throw error;
    }
    await sleep(100);
    return underConfigLock(write, tries - 1);
  }
};

// Detached: the agent checks out the branch it works on itself.
export const ensureDetachedWorktree = async (cwd: string, dir: string) => {
  if (existsSync(dir)) {
    return;
  }
  await git(cwd, 'fetch', '-q', 'origin', 'main').catch(() => undefined);
  await serially(() => git(cwd, 'worktree', 'add', '-q', '--detach', dir, 'origin/main'));
};

// For a worktree whose agent is gone: what it left half done goes with it.
export const dropWorktree = async (cwd: string, dir: string, branch: string) => {
  await serially(async () => {
    // The merged-worktree sweep may have removed it first (#2242).
    if (existsSync(dir)) {
      await git(cwd, 'worktree', 'remove', '--force', dir);
    } else {
      await git(cwd, 'worktree', 'prune');
    }
    await git(cwd, 'branch', '-D', branch).catch(() => undefined);
  });
};

const indexOf = async (dir: string) => path.resolve(dir, await git(dir, 'rev-parse', '--git-path', 'index'));

// A new agent counts as activity, so it is not taken for hung before it has changed anything.
export const markActive = async (dir: string) => {
  const now = new Date();
  await utimes(await indexOf(dir), now, now);
};

const mtime = (file: string) =>
  stat(file).then(
    ({ mtimeMs }) => mtimeMs,
    () => 0,
  );

// The newest of its last commit, its index (written on add, commit and checkout) and its changed files.
const lastActivity = async (dir: string) => {
  const commit = Number(await git(dir, 'log', '-1', '--format=%ct')) * 1000;
  const index = await indexOf(dir);
  const files = (await git(dir, 'ls-files', '-m', '-o', '--exclude-standard'))
    .split('\n')
    .filter(Boolean)
    .map(file => path.join(dir, file));
  return Math.max(commit, ...(await Promise.all([index, ...files].map(mtime))));
};

export const idle = async (dir: string) => Date.now() - (await lastActivity(dir)) >= hungMs();

export const alive = async (dir: string) => (await processesIn(dir)).length > 0;

export const stopIn = async (dir: string) => {
  const pids = await processesIn(dir);
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
};
