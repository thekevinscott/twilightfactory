import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { redFixerOwner } from '../../../../packages/twilight-factory/src/red-fixer.ts';

type Owner = ReturnType<typeof redFixerOwner>;
type GitHub = Parameters<Owner['start']>[2];

const repoWithWorktree = (branch: string) => {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'tf-exit-check-')));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('worktree', 'add', '-q', `.worktrees/${branch}`, '-b', branch);
  return { cwd, dir: path.join(cwd, '.worktrees', branch) };
};

// #765: the fixer ended while tend was still reading its worktree's processes, and tend then marked it at work again.
test('It drops 🟡 when the red fixer ends while tf is checking whether it is at work', async () => {
  const run = { id: 1, url: 'https://example.invalid/run/1', headSha: 'aaa', status: 'completed', conclusion: 'failure' };
  const { cwd, dir } = repoWithWorktree(`red-${run.id}`);
  let done: () => void = () => undefined;
  const fixer = redFixerOwner(async (_name, _cwd, _task, onDone) => {
    done = onDone ?? done;
    return 'run-1';
  }, () => undefined);
  const github = {} as GitHub;
  await fixer.start(cwd, run, github, 'o/r');
  expect(fixer.working()).toBe(true);

  const leftover = spawn('sleep', ['30'], { cwd: dir, stdio: 'ignore' });
  try {
    const tending = fixer.tend(cwd, github, 'o/r', [40], run as Parameters<Owner['tend']>[4], () => undefined);
    done();
    await tending;
    expect(fixer.working()).toBe(false);
  } finally {
    leftover.kill();
  }
});
