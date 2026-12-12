/**
 * Agents get GitHub data from tf, never the gh CLI. tf puts main's tests runs in the speed agent's worktree, so its guard refuses
 * every gh, read-only `gh run` included (#1395). #1310 had let those through.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const worktree = (name: string) => {
  const dir = join(mkdtempSync(join(tmpdir(), 'tf-worker-speed-')), '.worktrees', name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const run = (cwd: string, command: string) =>
  spawnSync('node', [guard], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' });

/** Read and write `gh run` calls, chains and pipes that hide another gh, and `git push` are all refused for the tests-speed agent. */
test.skip.each([
  'gh run list --workflow tests.yml --branch main --limit 5 --json databaseId,conclusion',
  'gh run view 123 --json jobs',
  'gh run download 123 --pattern test-results-* --dir /tmp/speed/123',
  'gh run rerun 123',
  'gh run cancel 123',
  'gh run watch 123',
  'gh workflow run tests.yml',
  'gh issue create --title x',
  'gh run list; gh issue create --title x',
  'gh run view 123 && gh run rerun 123',
  'gh run list | sh',
  'git push origin agent-tests-speed',
])('The tests-speed agent may not run %s', command => {
  const { status, stderr } = run(worktree('agent-tests-speed'), command);
  expect(status).toBe(2);
  expect(stderr).toContain('comment.md');
});

/** No other worker gets `gh run` either. */
test.skip.each(['gh run list', 'gh run view 123 --json jobs'])('Other workers may not run %s', command => {
  expect(run(worktree('issue-12'), command).status).toBe(2);
  expect(run(worktree('agent-qa'), command).status).toBe(2);
});
