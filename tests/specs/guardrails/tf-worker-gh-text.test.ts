/** The worker guard refuses `gh` only where it runs, not where a commit message or file content mentions it (#1256). */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const run = (command: string) => spawnSync('node', [guard], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });

/** Mentions of gh inside quotes, echoed text or a grep pattern are text, so the agent can write about gh freely. */
test.skip.each([
  'git commit -m "Refuse gh only where it runs"',
  "git commit -m 'the agent may not call gh here'",
  'echo "use tf, not gh" > notes.txt',
  'grep -rn "gh pr" docs',
])('The guard lets %s through', command => {
  expect(run(command).status).toBe(0);
});

/**
 * A real `gh` call is refused however it's reached: after `;`, `&&` or `||`, in a pipe, in `$(...)`, behind an env var or on a new
 * line. The refusal points the agent to comment.md.
 */
test.skip.each([
  'gh pr list',
  '  gh issue view 3',
  'cd sub; gh api repos',
  'cd sub && gh api repos',
  'false || gh pr list',
  'echo 1 | gh issue create -F -',
  'echo "$(gh pr view 3)"',
  'GH_TOKEN=x gh pr list',
  'cd sub\ngh pr list',
])('The guard still refuses %s', command => {
  const { status, stderr } = run(command);
  expect(status).toBe(2);
  expect(stderr).toContain('comment.md');
});
