/**
 * The QA agent stages situations on the sample repo with gh and git push. Its guard lets those through for the sample repo only;
 * tf's own repo and every other worker stay refused (#1248).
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
  const dir = join(mkdtempSync(join(tmpdir(), 'tf-worker-qa-')), '.worktrees', name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const run = (cwd: string, command: string) =>
  spawnSync('node', [guard], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' });

/** Each form that targets the sample repo passes: `-R`, `--repo`, a `cd` into it, or `git -C`. */
test.each([
  'gh pr list -R thekevinbot/sample-repo',
  'gh issue close 3 --repo thekevinbot/sample-repo',
  'cd /tmp/qa/sample-repo && gh pr create --fill',
  'git -C /tmp/qa/sample-repo push origin main',
])('The QA agent may run %s', command => {
  expect(run(worktree('agent-qa'), command).status).toBe(0);
});

/** Commands with no repo, or aimed at tf's own repo, are refused, even when a second flag names the sample repo. */
test.each([
  'gh pr list',
  'git push origin agent-qa',
  'gh issue create -R thekevinscott/twilightfactory --title x',
  'gh pr comment 5 -R thekevinscott/twilightfactory -b x --repo thekevinbot/sample-repo',
])('The QA agent may not run %s', command => {
  const { status, stderr } = run(worktree('agent-qa'), command);
  expect(status).toBe(2);
  expect(stderr).toContain('comment.md');
});

/** The exception belongs to the QA agent's worktree. Issue agents and other scheduled agents are still refused. */
test.each(['gh pr list -R thekevinbot/sample-repo', 'git -C /tmp/qa/sample-repo push origin main'])('Other workers may not run %s', command => {
  expect(run(worktree('issue-12'), command).status).toBe(2);
  expect(run(worktree('agent-other'), command).status).toBe(2);
});
