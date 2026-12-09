/**
 * Worktrees of an issue agent's own subagents (#1654). A subagent works in `.worktrees/issue-<N>-<suffix>`, branched from its parent's `issue-<N>`, and the parent merges it back. tf must find one agent for issue N and leave the subagent's worktree alone while the parent works.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { agentIssues, branchIssue } from '../../../../packages/twilight-factory/src/agent-worktree.ts';
import { sweepWorktrees } from '../../../../packages/twilight-factory/src/worktrees.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// The worktrees here are fresh; a fresh one counts as an agent at work in it (#687).
beforeEach(() => {
  process.env.TF_HUNG_MS = '1';
});

// issue-12 pushed to a local origin, and issue-12-a branched from it with a commit of its own.
const repoWithSubagent = () => {
  const origin = mkdtempSync(path.join(tmpdir(), 'tf-subagent-origin-'));
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'tf-subagent-')));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '.worktrees/issue-12', '-b', 'issue-12', 'origin/main');
  const parent = path.join(repo, '.worktrees', 'issue-12');
  git(parent, 'commit', '-q', '--allow-empty', '-m', 'parent');
  git(parent, 'push', '-q', 'origin', 'issue-12');
  git(repo, 'worktree', 'add', '-q', '.worktrees/issue-12-a', '-b', 'issue-12-a', 'issue-12');
  const subagent = path.join(repo, '.worktrees', 'issue-12-a');
  git(subagent, 'commit', '-q', '--allow-empty', '-m', 'subagent');
  return { repo, parent, subagent };
};

/** `issue-12-a` maps to no issue, so tf never starts or finds a second agent for issue 12 from it. */
test("A subagent's issue-<N>-<suffix> branch is not taken for issue N's own", () => {
  expect(branchIssue('issue-12-a')).toBeUndefined();
  expect(branchIssue('issue-12')).toBe(12);
});

/** The parent's worktree is the one agent for the issue, so the mod doesn't start a duplicate. */
test('With issue-12 and its subagent issue-12-a both present, tf finds one agent for issue 12, in issue-12', async () => {
  const { repo, parent } = repoWithSubagent();
  expect(await agentIssues(repo)).toEqual([{ issue: 12, dir: parent }]);
});

/** The parent may still merge the subagent's work, so removing it early would lose commits. */
test("The sweep leaves a subagent's worktree alone while its parent's pull request is open", async () => {
  const { repo, subagent } = repoWithSubagent();
  await sweepWorktrees(repo, new Map());
  expect(existsSync(subagent)).toBe(true);
  expect(git(repo, 'branch', '--list', 'issue-12-a')).not.toBe('');
});

/** The parent merged the subagent's branch back and its PR merged, so nothing is lost by removing it. */
test("Once the parent's pull request merges, the sweep removes a subagent worktree the parent merged back", async () => {
  const { repo, parent, subagent } = repoWithSubagent();
  git(parent, 'merge', '-q', '--no-edit', 'issue-12-a');
  git(parent, 'push', '-q', 'origin', 'issue-12');
  const lines = await sweepWorktrees(repo, new Map([['issue-12', { number: 50, merged: true }]]));
  expect(lines).toContain('#50 merged: removed .worktrees/issue-12-a and branch issue-12-a');
  expect(existsSync(subagent)).toBe(false);
  expect(git(repo, 'branch', '--list', 'issue-12-a')).toBe('');
});

/** The subagent's commits never reached the parent, so the sweep keeps them and says why. */
test('Once the parent closes, the sweep keeps a subagent worktree whose commits the parent never merged back', async () => {
  const { repo, subagent } = repoWithSubagent();
  const lines = await sweepWorktrees(repo, new Map([['issue-12', { number: 50, merged: true }]]));
  expect(lines).toContain('#50 merged: kept .worktrees/issue-12-a: unpushed commits');
  expect(existsSync(subagent)).toBe(true);
});
