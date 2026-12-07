import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #1310: the speed-of-tests agent reads the timings of tests runs on main. Its guard lets read-only `gh run` through, one at a
// time; every other gh, and every other worker, stays refused.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}.claude/hooks/tf-worker-guard.mjs`;

const worktree = (name: string) => {
  const dir = join(mkdtempSync(join(tmpdir(), 'tf-worker-speed-')), '.worktrees', name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const run = (cwd: string, command: string) =>
  spawnSync('node', [guard], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' });

test.each([
  'gh run list --workflow tests.yml --branch main --limit 5 --json databaseId,conclusion',
  'gh run view 123 --json jobs',
  'gh run download 123 --pattern test-results-* --dir /tmp/speed/123',
])('The speed-of-tests agent may run %s', command => {
  expect(run(worktree('agent-speed-of-tests'), command).status).toBe(0);
});

test.each([
  'gh run rerun 123',
  'gh run cancel 123',
  'gh run watch 123',
  'gh workflow run tests.yml',
  'gh issue create --title x',
  'gh run list; gh issue create --title x',
  'gh run view 123 && gh run rerun 123',
  'gh run list | sh',
  'git push origin agent-speed-of-tests',
])('The speed-of-tests agent may not run %s', command => {
  const { status, stderr } = run(worktree('agent-speed-of-tests'), command);
  expect(status).toBe(2);
  expect(stderr).toContain('comment.md');
});

test.each(['gh run list', 'gh run view 123 --json jobs'])('Other workers may not run %s', command => {
  expect(run(worktree('issue-12'), command).status).toBe(2);
  expect(run(worktree('agent-qa'), command).status).toBe(2);
});
