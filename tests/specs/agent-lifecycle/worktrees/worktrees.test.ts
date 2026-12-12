/**
 * tf's sweep of worktrees and its pull of main. tf removes the worktree and branch of a closed pull request unless that would lose work, and fast-forwards the checkout's main after a merge. Each test runs tf in a local repo whose upstream is a bare repo, so git works without a network.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { copiedRepos } from '../../../fixture-copy.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A repo whose origin/main already holds each branch's commit, as after a fetch of the merged PR. An empty bare repo
// sits beside it for `upstreamAhead`.
const repoWith = (...branches: string[]) =>
  path.join(
    copiedRepos(`worktrees.test:${branches.join(',')}`, 'tf-worktrees-', () => buildRepoWith(branches)),
    'repo',
  );

const buildRepoWith = (branches: string[]) => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-worktrees-template-'));
  const repo = path.join(root, 'repo');
  const bare = path.join(root, 'upstream.git');
  mkdirSync(repo);
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  for (const branch of branches) {
    git(repo, 'worktree', 'add', '-q', `.worktrees/${branch}`, '-b', branch, 'origin/main');
    git(path.join(repo, '.worktrees', branch), 'commit', '-q', '--allow-empty', '-m', branch);
    git(repo, 'update-ref', 'refs/remotes/origin/main', branch);
  }
  return root;
};

const hasBranch = (repo: string, branch: string) => git(repo, 'branch', '--list', branch) !== '';

// Points main's upstream at the bare repo beside it, one commit ahead, so `git pull` works without a network.
const upstreamAhead = (repo: string) => {
  const bare = path.join(repo, '..', 'upstream.git');
  git(repo, 'push', '-q', bare, 'main');
  const ahead = git(bare, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'merged upstream');
  git(bare, 'update-ref', 'refs/heads/main', ahead);
  git(repo, 'remote', 'add', 'upstream', bare);
  git(repo, 'config', 'branch.main.remote', 'upstream');
  git(repo, 'config', 'branch.main.merge', 'refs/heads/main');
  return git(bare, 'rev-parse', '--short', ahead);
};

// A worktree that changed within TF_HUNG_MS may have a Claude Code subagent at work in it (#687); these worktrees are all fresh.
const startIn = async (terminal: Parameters<typeof startTf>[0], repo: string, fixture = 'worktrees/closed', hungMs = '1') =>
  (await startTf(terminal, { fixture, cwd: repo, cols: 160, env: { GH_TOKEN: 'gho_worktrees', TF_POLL_MS: '50', TF_HUNG_MS: hungMs } })).term;

/** Merged work is on main, so tf cleans up after it without being asked. */
test.skip('It removes the worktree and branch of a merged pull request', async ({ terminal }) => {
  const repo = repoWith('merged');
  await waitForStatus(await startIn(terminal, repo), '#44 merged: removed .worktrees/merged and branch merged');
  expect(existsSync(path.join(repo, '.worktrees/merged'))).toBe(false);
  expect(hasBranch(repo, 'merged')).toBe(false);
});

/** A removal cut short leaves the directory without its `.git`, which `git worktree remove` refuses (#1422). tf clears the rest of it. */
test.skip('It removes what is left of a merged worktree that lost its .git', async ({ terminal }) => {
  const repo = repoWith('merged');
  writeFileSync(path.join(repo, '.gitignore'), '.worktrees/\n');
  git(repo, 'add', '.gitignore');
  git(repo, 'commit', '-q', '-m', 'ignore worktrees');
  rmSync(path.join(repo, '.worktrees/merged/.git'));
  writeFileSync(path.join(repo, '.worktrees/merged/leftover.txt'), 'left\n');
  await waitForStatus(await startIn(terminal, repo), '#44 merged: removed .worktrees/merged and branch merged');
  expect(existsSync(path.join(repo, '.worktrees/merged'))).toBe(false);
  expect(git(repo, 'worktree', 'list')).not.toContain('merged');
  expect(hasBranch(repo, 'merged')).toBe(false);
});

/** A closed pull request whose commits are all pushed loses nothing when its worktree goes. */
test.skip('It removes the worktree and branch of a pull request closed without merging', async ({ terminal }) => {
  const repo = repoWith('unmerged');
  await waitForStatus(await startIn(terminal, repo), '#41 closed: removed .worktrees/unmerged and branch unmerged');
  expect(existsSync(path.join(repo, '.worktrees/unmerged'))).toBe(false);
  expect(hasBranch(repo, 'unmerged')).toBe(false);
});

/** The branch of a pull request closed unmerged goes with `git branch -D`, so the worktree is all that keeps an undelivered commit (#1518). */
test.skip('It keeps the worktree and branch of a pull request closed without merging that hold a commit no remote has', async ({ terminal }) => {
  const repo = repoWith('unmerged');
  git(path.join(repo, '.worktrees/unmerged'), 'commit', '-q', '--allow-empty', '-m', 'after close');
  const head = git(repo, 'rev-parse', 'unmerged');
  await waitForStatus(await startIn(terminal, repo), '#41 closed: kept .worktrees/unmerged: unpushed commits');
  expect(existsSync(path.join(repo, '.worktrees/unmerged'))).toBe(true);
  expect(hasBranch(repo, 'unmerged')).toBe(true);
  expect(git(repo, 'rev-parse', 'unmerged')).toBe(head);
});

/** With no pull request to go by, a branch already in main is enough to clean up on start. */
test.skip('It removes at startup a worktree whose pushed branch is merged into main', async ({ terminal }) => {
  const repo = repoWith('old');
  git(repo, 'update-ref', 'refs/remotes/origin/old', 'old');
  await waitForStatus(await startIn(terminal, repo, 'worktrees/none'), 'old merged into main: removed .worktrees/old and branch old');
  expect(existsSync(path.join(repo, '.worktrees/old'))).toBe(false);
  expect(hasBranch(repo, 'old')).toBe(false);
});

/** A fresh worktree is where an agent is about to work, so the sweep must not take it. */
test.skip('It keeps a new worktree that has not been pushed', async ({ terminal }) => {
  const repo = repoWith('old');
  git(repo, 'update-ref', 'refs/remotes/origin/old', 'old');
  git(repo, 'worktree', 'add', '-q', '.worktrees/fresh', '-b', 'fresh', 'origin/main');
  await waitForStatus(await startIn(terminal, repo, 'worktrees/none'), 'old merged into main: removed .worktrees/old');
  expect(existsSync(path.join(repo, '.worktrees/fresh'))).toBe(true);
  expect(hasBranch(repo, 'fresh')).toBe(true);
});

/** The checkout tf runs from follows main, so tf runs the code that just merged. */
test.skip('It fast-forwards main when a pull request merges', async ({ terminal }) => {
  const repo = repoWith();
  const sha = upstreamAhead(repo);
  await waitForStatus(await startIn(terminal, repo), `tf: pulled main to ${sha}`);
  expect(git(repo, 'rev-parse', '--short', 'main')).toBe(sha);
});

/** after_pull runs on the new commit, so the build matches the code tf will run next. */
test.skip('It runs after_pull once it fast-forwards main', async ({ terminal }) => {
  const repo = repoWith();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), 'after_pull = "git rev-parse --short HEAD > built"\n');
  git(repo, 'add', '.twilightfactory.toml');
  git(repo, 'commit', '-q', '-m', 'config');
  const sha = upstreamAhead(repo);
  await waitForStatus(await startIn(terminal, repo), 'tf: ran after_pull: git rev-parse --short HEAD > built');
  expect(readFileSync(path.join(repo, 'built'), 'utf8').trim()).toBe(sha);
});

/** An unknown key in the config warns but must not stop the build. */
test.skip('It runs after_pull when the config also has a key tf does not know', async ({ terminal }) => {
  const repo = repoWith();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), 'after_pull = "git rev-parse --short HEAD > built"\nadded_later = true\n');
  git(repo, 'add', '.twilightfactory.toml');
  git(repo, 'commit', '-q', '-m', 'config');
  const sha = upstreamAhead(repo);
  await waitForStatus(await startIn(terminal, repo), 'tf: ran after_pull: git rev-parse --short HEAD > built');
  expect(readFileSync(path.join(repo, 'built'), 'utf8').trim()).toBe(sha);
});

/** A failed build shows its stderr, so a broken build is seen instead of tf running stale code in silence. */
test.skip('It shows when after_pull fails', async ({ terminal }) => {
  const repo = repoWith();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), 'after_pull = "echo no compiler >&2; exit 3"\n');
  git(repo, 'add', '.twilightfactory.toml');
  git(repo, 'commit', '-q', '-m', 'config');
  upstreamAhead(repo);
  await waitForStatus(await startIn(terminal, repo), 'tf: after_pull failed: no compiler');
});

/** Of a build's output, tf shows the line with the error, not the command echo or the exit status line. */
test.skip('It shows the error line when after_pull fails', async ({ terminal }) => {
  const repo = repoWith();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), `after_pull = "echo '$ wireit' >&2; echo 'a.ts: error TS2304'; echo 'exit status 2' >&2; exit 2"\n`);
  git(repo, 'add', '.twilightfactory.toml');
  git(repo, 'commit', '-q', '-m', 'config');
  upstreamAhead(repo);
  await waitForStatus(await startIn(terminal, repo), 'tf: after_pull failed: a.ts: error TS2304');
});

/** A local edit in the checkout must not freeze tf's own code (#1742). The pull goes through and the edit stays. */
test.skip('It pulls main past an uncommitted edit and keeps the edit', async ({ terminal }) => {
  const repo = repoWith();
  writeFileSync(path.join(repo, 'tracked.txt'), 'one\n');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-q', '-m', 'tracked');
  const sha = upstreamAhead(repo);
  writeFileSync(path.join(repo, 'tracked.txt'), 'two\n');
  await waitForStatus(await startIn(terminal, repo), `tf: pulled main to ${sha}`);
  expect(git(repo, 'rev-parse', '--short', 'main')).toBe(sha);
  expect(readFileSync(path.join(repo, 'tracked.txt'), 'utf8')).toBe('two\n');
});

/** When the pull would overwrite the local edit, tf leaves both alone and shows git's reason. */
test.skip('It leaves main and the edit alone when origin/main changes the edited file', async ({ terminal }) => {
  const repo = repoWith();
  writeFileSync(path.join(repo, 'tracked.txt'), 'one\n');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-q', '-m', 'tracked');
  const before = git(repo, 'rev-parse', 'main');
  upstreamAhead(repo);
  const bare = git(repo, 'remote', 'get-url', 'upstream');
  const clone = mkdtempSync(path.join(tmpdir(), 'tf-clone-'));
  git(clone, 'clone', '-q', bare, '.');
  writeFileSync(path.join(clone, 'tracked.txt'), 'upstream\n');
  git(clone, 'commit', '-q', '-am', 'change tracked');
  git(clone, 'push', '-q', 'origin', 'main');
  writeFileSync(path.join(repo, 'tracked.txt'), 'two\n');
  await waitForStatus(await startIn(terminal, repo), 'tf: did not pull main: error: Your local changes to the following files would be overwritten by merge:');
  expect(git(repo, 'rev-parse', 'main')).toBe(before);
  expect(readFileSync(path.join(repo, 'tracked.txt'), 'utf8')).toBe('two\n');
});

/** Someone switched branches by hand, so tf says so and does not move their branch. */
test.skip('It leaves the checkout alone when it is not on main', async ({ terminal }) => {
  const repo = repoWith();
  upstreamAhead(repo);
  git(repo, 'checkout', '-q', '-b', 'elsewhere');
  await waitForStatus(await startIn(terminal, repo), 'tf: did not pull main: the checkout is on elsewhere');
});

/** With no upstream, tf shows git's message instead of failing in silence. */
test.skip('It says it did not pull main when main tracks no branch', async ({ terminal }) => {
  const repo = repoWith();
  upstreamAhead(repo);
  git(repo, 'config', '--unset', 'branch.main.merge');
  await waitForStatus(await startIn(terminal, repo), 'tf: did not pull main: There is no tracking information for main');
});

/** An unreachable upstream shows git's error, so a stale checkout has a visible cause. */
test.skip('It says why it did not pull main when the fetch fails', async ({ terminal }) => {
  const repo = repoWith();
  upstreamAhead(repo);
  const missing = mkdtempSync(path.join(tmpdir(), 'tf-gone-'));
  rmSync(missing, { recursive: true });
  git(repo, 'remote', 'set-url', 'upstream', missing);
  await waitForStatus(await startIn(terminal, repo), `tf: did not pull main: fatal: '${missing}' does not appear to be a git repository`);
});

/** Uncommitted files are work no remote has, so the sweep keeps them and says why. */
test.skip('It keeps the worktree of a merged pull request with uncommitted changes', async ({ terminal }) => {
  const repo = repoWith('dirty');
  writeFileSync(path.join(repo, '.worktrees/dirty/notes.txt'), 'work in progress\n');
  await waitForStatus(await startIn(terminal, repo), '#42 merged: kept .worktrees/dirty: uncommitted changes');
  expect(existsSync(path.join(repo, '.worktrees/dirty/notes.txt'))).toBe(true);
  expect(hasBranch(repo, 'dirty')).toBe(true);
});

/** Removing a worktree under a live process breaks that process's shell, so the sweep names the pid and waits. */
test.skip('It keeps the worktree of a merged pull request while a process runs in it', async ({ terminal, onTestFinished }) => {
  const repo = repoWith('busy');
  const busy = spawn('sleep', ['600'], { cwd: path.join(repo, '.worktrees/busy') });
  onTestFinished(() => void busy.kill());
  await waitForStatus(await startIn(terminal, repo), `#43 merged: kept .worktrees/busy: a process is running in it (pid ${busy.pid})`);
  expect(existsSync(path.join(repo, '.worktrees/busy'))).toBe(true);
});

/** A Claude Code subagent runs inside its parent's process, so between commands no process is in its worktree (#687). A recent change is the sign it may still be at work. */
test.skip('It keeps the worktree of a merged pull request that changed within TF_HUNG_MS, as an agent may still be working in it', async ({ terminal }) => {
  const repo = repoWith('merged');
  await waitForStatus(
    await startIn(terminal, repo, 'worktrees/closed', '600000'),
    '#44 merged: kept .worktrees/merged: it changed in the last 10 min, so an agent may still be working in it',
  );
  expect(existsSync(path.join(repo, '.worktrees/merged'))).toBe(true);
  expect(hasBranch(repo, 'merged')).toBe(true);
});

/** The agent can go quiet for longer than TF_HUNG_MS mid-run, and then commit (#906). Its state file saying working keeps the worktree. */
test.skip('It keeps the worktree of a merged pull request while its agent is working', async ({ terminal }) => {
  const repo = repoWith('merged');
  const state = path.join(repo, '.worktrees/merged/.state');
  mkdirSync(path.join(state, 'pr'), { recursive: true });
  writeFileSync(path.join(state, '.gitignore'), '*\n');
  writeFileSync(path.join(state, 'pr/agent.json'), `${JSON.stringify({ state: 'working', tries: 1, pid: process.pid })}\n`);
  await waitForStatus(await startIn(terminal, repo), '#44 merged: kept .worktrees/merged: its agent is working (.state/pr/agent.json)');
  expect(existsSync(path.join(repo, '.worktrees/merged'))).toBe(true);
  expect(hasBranch(repo, 'merged')).toBe(true);
});

/** A complete agent state lets the sweep go ahead, so a finished agent's worktree doesn't linger. */
test.skip('It removes the worktree of a merged pull request whose agent stopped working', async ({ terminal }) => {
  const repo = repoWith('merged');
  const state = path.join(repo, '.worktrees/merged/.state');
  mkdirSync(path.join(state, 'agent'), { recursive: true });
  writeFileSync(path.join(state, '.gitignore'), '*\n');
  writeFileSync(path.join(state, 'agent/agent.json'), `${JSON.stringify({ state: 'complete', tries: 1, pid: process.pid })}\n`);
  await waitForStatus(await startIn(terminal, repo), '#44 merged: removed .worktrees/merged and branch merged');
});

/** Its state file dates the last run; without it the agent would run again at once (scheduled README). The sweep removes the other merged worktree and keeps this one. */
test.skip('It leaves a scheduled agent worktree alone when its pull request merged', async ({ terminal }) => {
  const repo = repoWith('agent-qa', 'merged');
  const state = path.join(repo, '.worktrees/agent-qa/.state');
  mkdirSync(path.join(state, 'scheduled'), { recursive: true });
  writeFileSync(path.join(state, '.gitignore'), '*\n');
  writeFileSync(path.join(state, 'scheduled/agent.json'), `${JSON.stringify({ state: 'complete', tries: 1, due: '2026-12-07T05:00:00.000Z' })}\n`);
  const term = await waitForStatus(await startIn(terminal, repo), '#44 merged: removed .worktrees/merged and branch merged');
  expect(existsSync(path.join(state, 'scheduled/agent.json'))).toBe(true);
  expect(hasBranch(repo, 'agent-qa')).toBe(true);
  expect(term.getByText('agent-qa').cells).toEqual([]);
});
