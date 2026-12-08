import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #1515: Kevin signs off on a signing-check change with the `signed-off` label on its issue.
// An agent in that issue's worktree may then change the check; reads and spec commits never need it.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const worktree = `${root}.worktrees/issue-9`;
const guard = `${root}.claude/hooks/signing-guard.mjs`;

const fakeGh = (labels: string[]) => {
  const bin = mkdtempSync(join(tmpdir(), 'sign-off-'));
  const gh = join(bin, 'gh');
  const lines = labels.map(name => `${name}\\n`).join('');
  writeFileSync(gh, `#!/bin/sh\nprintf '${lines}'\n`);
  chmodSync(gh, 0o755);
  return bin;
};

const decide = (labels: string[], toolName: string, toolInput: Record<string, unknown>) => {
  const { stdout } = spawnSync('node', [guard], {
    input: JSON.stringify({ tool_name: toolName, tool_input: toolInput, cwd: worktree }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, PATH: `${fakeGh(labels)}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  return stdout.trim() ? JSON.parse(stdout).hookSpecificOutput?.permissionDecision : undefined;
};

const edit = ['Edit', { file_path: `${worktree}/.lefthook/install-pre-push.sh`, old_string: 'a', new_string: 'b' }] as const;

test('An agent on an issue Kevin signed off on may edit the hook install', () => {
  expect(decide(['signed-off'], ...edit)).toBeUndefined();
});

test('An agent on an issue without the sign-off is refused the same edit', () => {
  expect(decide(['bug'], ...edit)).toBe('deny');
});

test.each([
  'git commit -m "Spec: pre-push hook from just install survives lefthook sync"',
  "git commit -F - <<'EOF'\nSpec for .lefthook/install-pre-push.sh\n\nRed: tests/specs/lefthook/install-pre-push.test.ts\nEOF",
  'cat .lefthook/install-pre-push.sh justfile',
  'grep -n "just install" justfile',
])('An agent without the sign-off may still run `%s`', command => {
  expect(decide([], 'Bash', { command })).toBeUndefined();
});
