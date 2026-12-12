/** The worker guard refuses `git push` only where it runs, not where a commit message quotes it (#1555). */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const run = (command: string) =>
  spawnSync('node', [guard], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: '/nonexistent' }),
    encoding: 'utf8',
  });

/**
 * A `Red:` section often quotes a rejected push. Quoted in `-m`, in backticks, or in a heredoc message, it is text and the commit
 * goes through.
 */
test.skip.each([
  'git commit -m "Red: ... git push origin x rejected"',
  "git commit -m 'Red: ... git push origin x rejected'",
  'git commit -m "Red: \\`git push origin x\\` was rejected"',
  'git commit -m "Red: it\'s the hint: \\`git push --set-upstream origin x\\`"',
  'git commit -F - <<EOF\nRed: \\`git push origin x\\` was rejected\nEOF',
  "git commit -F - <<'EOF'\nRed: `git push origin x` was rejected\nEOF",
])('The guard lets %s through', command => {
  expect(run(command).status).toBe(0);
});

/** A real push is refused, whether chained after a commit or run through `$(...)` or backticks. */
test.skip.each([
  'git push origin x',
  'git commit -m "done" && git push origin x',
  'echo "$(git push origin x)"',
  'echo "`git push origin x`"',
  'git commit -F - <<EOF\n$(git push origin x)\nEOF',
])('The guard still refuses %s', command => {
  const { status, stderr } = run(command);
  expect(status).toBe(2);
  expect(stderr).toContain('comment.md');
});
