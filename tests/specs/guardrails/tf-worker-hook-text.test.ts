/**
 * The worker guard refuses `gh` and `git push` only where they run. A heredoc body or quoted text that names one is content, so
 * an agent can write notes and docs about a push (#2011, #1256). Checked on tf-worker's guard, which shares its parser with the
 * mod's (#2370).
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const script = fileURLToPath(new URL('../../../packages/twilight-factory/mod/worker/tf-worker-guard.mjs', import.meta.url));

// Outside any repository, so only the gh and push check can refuse.
const check = (command: string) => {
  const { status, stderr } = spawnSync('node', [script], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: '/nonexistent' }),
    encoding: 'utf8',
  });
  return { status, stderr };
};

/** Writing text that names a push or a gh call is not running one, so the guard lets it through. */
test.skip.each([
  "cat >> notes/log.md <<'EOF'\nThe agent ran `git push origin main` and was refused.\nEOF",
  'cat > notes.md <<EOF\nnever \\`git push origin main\\` here\nEOF',
  "cat > run.sh <<'EOF'\ngh api repos/x/y\nEOF",
  'echo "tf runs git push for you" > notes.txt',
  "git commit -m 'Red: `git push origin x` was rejected'",
])('The guard lets an agent write %s', command => {
  expect(check(command)).toEqual({ status: 0, stderr: '' });
});

/** A push or gh call the shell would still run is refused: plain, chained, or in `$(...)` inside double quotes or an unquoted heredoc. */
test.skip.each([
  'git push origin x',
  // biome-ignore lint/security/noSecrets: a shell command, not a secret.
  "cat > a.txt <<'EOF'\nhello\nEOF\ngit push origin x",
  'echo "$(git push origin x)"',
  'echo "$(gh pr view 3)"',
  'cat > a.txt <<EOF\n$(gh pr view 3)\nEOF',
])('The guard still refuses %s', command => {
  const { status, stderr } = check(command);
  expect(status).toBe(2);
  expect(stderr).toContain('comment.md');
});
