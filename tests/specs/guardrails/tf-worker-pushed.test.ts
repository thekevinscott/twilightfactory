/**
 * An agent ran `git reset HEAD~1` over a commit tf had already pushed and committed it again, so tf's push failed non-fast-forward.
 * tf-worker's guard refuses to rewrite a commit that is on origin (#1041).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { copiedRepos } from '../../fixture-copy.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

const commit = (dir: string, file: string) => {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, 'add', file);
  git(dir, 'commit', '-qm', `Add ${file}`);
};

// A clone on issue-12 whose one commit past main is pushed; `local` adds one that isn't.
const clone = (local: boolean) =>
  join(
    copiedRepos(`tf-worker-pushed:clone:${local}`, 'tf-worker-pushed-', () => {
      const base = mkdtempSync(join(tmpdir(), 'tf-worker-pushed-template-'));
      const origin = join(base, 'origin.git');
      const dir = join(base, 'work');
      git(base, 'init', '-q', '--bare', origin);
      git(base, 'clone', '-q', origin, dir);
      commit(dir, 'README.md');
      git(dir, 'push', '-q', 'origin', 'HEAD:main');
      git(dir, 'checkout', '-qb', 'issue-12');
      commit(dir, 'pushed.ts');
      git(dir, 'push', '-q', 'origin', 'issue-12');
      if (local) {
        commit(dir, 'local.ts');
      }
      return base;
    }),
    'work',
  );

const run = (cwd: string, command: string) =>
  spawnSync('node', [guard], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' });

/** Reset, amend and rebase over a pushed commit are refused, with a message that says the commit is already pushed. */
test.skip.each([
  'git reset HEAD~1',
  'git reset --soft HEAD~1',
  'git reset --hard HEAD^',
  'git reset --mixed origin/main',
  'git commit --amend --no-edit',
  'git add -A && git commit --amend -m "Keep a tab picked"',
  'git rebase origin/main',
  'git rebase -i HEAD~1',
])('The guard refuses to rewrite a pushed commit: %s', command => {
  const { status, stderr } = run(clone(false), command);
  expect(status).toBe(2);
  expect(stderr).toContain('already pushed');
});

/** A commit that only exists locally can still be amended or rebased. */
test.skip.each(['git commit --amend --no-edit', 'git rebase origin/issue-12'])('The guard lets %s rewrite a commit that is not pushed yet', command => {
  expect(run(clone(true), command).status).toBe(0);
});

/** Commands that don't move the branch below what's pushed pass: unstaging, a reset to the pushed tip, aborting a rebase, a new commit. */
test.skip.each([
  'git reset',
  'git reset HEAD pushed.ts',
  'git reset -- pushed.ts',
  'git reset --hard',
  'git reset --hard origin/issue-12',
  'git rebase --abort',
  'git commit -m "Fix bar"',
])('The guard lets %s through on a pushed branch', command => {
  expect(run(clone(false), command).status).toBe(0);
});

/** A branch with no upstream has nothing on origin to break, so any rewrite there is fine. */
test.skip('The guard lets an agent rewrite a branch that was never pushed', () => {
  const dir = clone(false);
  git(dir, 'checkout', '-qb', 'issue-13');
  expect(run(dir, 'git reset HEAD~1').status).toBe(0);
});
