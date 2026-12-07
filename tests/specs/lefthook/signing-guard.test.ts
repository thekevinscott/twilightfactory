import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #1286: no agent weakens or turns off the signed-commit check without Kevin approving it in a Claude Code prompt.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const worktree = `${root}.worktrees/issue-9`;

interface Hook {
  matcher?: string;
  hooks: { type: string; command: string }[];
}

const settingsFile = `${root}.claude/settings.json`;
const settings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {};
const preToolUse: Hook[] = settings.hooks?.PreToolUse ?? [];

const decide = (toolName: string, toolInput: Record<string, unknown>) => {
  const decisions = preToolUse
    .filter(({ matcher }) => !matcher || new RegExp(`^(?:${matcher})$`).test(toolName))
    .flatMap(({ hooks }) => hooks)
    .map(({ command }) => {
      const { stdout } = spawnSync('bash', ['-c', command], {
        input: JSON.stringify({ tool_name: toolName, tool_input: toolInput, cwd: worktree }),
        env: { ...process.env, CLAUDE_PROJECT_DIR: root },
        encoding: 'utf8',
      });
      return stdout.trim() ? JSON.parse(stdout).hookSpecificOutput?.permissionDecision : undefined;
    });
  return decisions.find(Boolean);
};

test('An agent editing lefthook.yml gets refused, not allowed', () => {
  expect(decide('Edit', { file_path: `${worktree}/lefthook.yml`, old_string: 'pre-push:', new_string: '' })).toBe('deny');
});

test.each([
  ['Write', { file_path: `${worktree}/.lefthook/signed-commits.sh`, content: 'exit 0\n' }],
  ['Write', { file_path: `${worktree}/lefthook-local.yml`, content: 'pre-push:\n  skip: true\n' }],
  ['Edit', { file_path: `${root}.git/hooks/pre-push`, old_string: 'a', new_string: 'b' }],
  ['Edit', { file_path: `${worktree}/.claude/settings.json`, old_string: 'a', new_string: 'b' }],
  ['Edit', { file_path: `${worktree}/.claude/hooks/signing-guard.mjs`, old_string: 'a', new_string: 'b' }],
])('An agent using %s on a hook file gets refused', (tool, input) => {
  expect(decide(tool, input)).toBe('deny');
});

test.each([
  "sed -i '/pre-push/d' lefthook.yml",
  'echo "exit 0" > .lefthook/signed-commits.sh',
  'trash-put lefthook.yml',
  'git checkout origin/old -- lefthook.yml',
  'cp /tmp/x .git/hooks/pre-push',
  'just install',
  'node_modules/.bin/lefthook install',
  'node_modules/.bin/lefthook run pre-push --config /tmp/empty.yml',
  'LEFTHOOK=0 git commit -m wip',
  'LEFTHOOK_EXCLUDE=signed-commits git commit -m wip',
  'git commit --no-verify -m wip',
  'git config core.hooksPath /tmp/none',
])('An agent running `%s` gets refused', command => {
  expect(decide('Bash', { command })).toBe('deny');
});

test.each([
  'cat lefthook.yml',
  'grep -n pre-push lefthook.yml',
  'git diff origin/main -- lefthook.yml',
  'git commit -m "Touch lefthook.yml docs"',
  'just lint',
  'git status',
])('An agent running `%s` is not asked', command => {
  expect(decide('Bash', { command })).toBeUndefined();
});

test('An agent editing other files is not asked', () => {
  expect(decide('Edit', { file_path: `${worktree}/README.md`, old_string: 'a', new_string: 'b' })).toBeUndefined();
});
