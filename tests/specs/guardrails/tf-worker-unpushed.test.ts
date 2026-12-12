/**
 * An agent that died with a commit tf had not pushed yet was started again, and the new run reset it away. tf-worker's guard refuses
 * a reset that drops a commit not on origin (#1551).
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

// The worktree a dead agent left: issue-12 holds one commit past main that tf never pushed.
const deadAgentWorktree = () =>
  join(
    copiedRepos('tf-worker-unpushed:dead-agent', 'tf-worker-unpushed-', () => {
      const base = mkdtempSync(join(tmpdir(), 'tf-worker-unpushed-template-'));
      const origin = join(base, 'origin.git');
      const dir = join(base, 'work');
      git(base, 'init', '-q', '--bare', origin);
      git(base, 'clone', '-q', origin, dir);
      commit(dir, 'README.md');
      git(dir, 'push', '-q', 'origin', 'HEAD:main');
      git(dir, 'checkout', '-qb', 'issue-12');
      commit(dir, 'spec.test.ts');
      return base;
    }),
    'work',
  );

const run = (cwd: string, command: string) =>
  spawnSync('node', [guard], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' });

/**
 * Any reset that moves the branch below its unpushed commit is refused with a message saying so, including a fetch then reset to
 * `origin/main`.
 */
test.skip.each([
  'git reset --hard origin/main',
  'git reset --hard HEAD~1',
  'git reset HEAD~1',
  'git reset --soft HEAD^',
  'git fetch -q origin && git reset --hard origin/main',
])('A restarted agent keeps the commit its dead run left unpushed: %s', command => {
  const { status, stderr } = run(deadAgentWorktree(), command);
  expect(stderr).toContain('not pushed yet');
  expect(status).toBe(2);
});

/** Resets that keep the commit, an amend, or a rebase that carries it along still pass. */
test.skip.each(['git reset --hard', 'git reset HEAD spec.test.ts', 'git reset -- spec.test.ts', 'git commit --amend --no-edit', 'git rebase origin/main'])(
  'The guard lets %s through on a branch with an unpushed commit',
  command => {
    expect(run(deadAgentWorktree(), command).status).toBe(0);
  },
);
