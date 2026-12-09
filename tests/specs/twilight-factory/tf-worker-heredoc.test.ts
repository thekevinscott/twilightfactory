import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #1522: gh or git push inside a heredoc body or a quoted script is file content, not a command.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const run = (command: string) => spawnSync('node', [guard], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });

test.each([
  "cat > .github/workflows/recheck.yml <<'EOF'\nrun: |\n  gh api repos/x/y\nEOF",
  'cat > notes.sh <<EOF\ngh api repos/x/y\ngit push origin main\nEOF',
  "sed -i '3a\\\ngh api repos/x/y' .github/workflows/recheck.yml",
])('The guard lets a file write through: %s', command => {
  expect(run(command).status).toBe(0);
});

test.each(['gh api repos/x/y', "cat > a.txt <<'EOF'\nhello\nEOF\ngh api repos/x/y", 'cat > a.txt <<EOF\n$(gh pr view 3)\nEOF'])(
  'The guard still refuses %s',
  command => {
    const { status, stderr } = run(command);
    expect(status).toBe(2);
    expect(stderr).toContain('comment.md');
  },
);
