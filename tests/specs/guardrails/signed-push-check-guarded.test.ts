/**
 * The Claude Code PreToolUse guard asks Kevin only before an edit to the push-time check script, `.lefthook/signed-commits.sh`. Nothing else asks and nothing is denied, since every prompt is one Kevin must answer (#1337).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const worktree = `${root}.worktrees/issue-9`;
const script = `${worktree}/.lefthook/signed-commits.sh`;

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

/** Write and Edit on the script ask, by absolute or relative path. */
test.skip.each([
  ['Write', { file_path: script, content: 'exit 0\n' }],
  ['Edit', { file_path: script, old_string: 'a', new_string: 'b' }],
  ['Edit', { file_path: '.lefthook/signed-commits.sh', old_string: 'a', new_string: 'b' }],
])('An agent using %s on the push-time check script gets asked', (tool, input) => {
  expect(decide(tool, input)).toBe('ask');
});

/** Shell commands that write, delete or restore the script ask too, or the guard would have a side door. */
test.skip.each([
  'echo "exit 0" > .lefthook/signed-commits.sh',
  "sed -i 's/exit 1/exit 0/' .lefthook/signed-commits.sh",
  'trash-put .lefthook/signed-commits.sh',
  'git checkout origin/old -- .lefthook/signed-commits.sh',
])('An agent running `%s` gets asked', command => {
  expect(decide('Bash', { command })).toBe('ask');
});

/** Files near the check, such as lefthook.yml, the hook itself or the guard, don't ask. The guard covers one script, and a copy outside the repo isn't it. */
test.skip.each([
  ['Edit', { file_path: `${worktree}/lefthook.yml`, old_string: 'pre-push:', new_string: '' }],
  ['Write', { file_path: `${worktree}/lefthook-local.yml`, content: 'pre-push:\n  skip: true\n' }],
  ['Edit', { file_path: `${root}.git/hooks/pre-push`, old_string: 'a', new_string: 'b' }],
  ['Edit', { file_path: `${worktree}/.claude/settings.json`, old_string: 'a', new_string: 'b' }],
  ['Edit', { file_path: `${worktree}/.claude/hooks/signing-guard.mjs`, old_string: 'a', new_string: 'b' }],
  ['Edit', { file_path: `${worktree}/.lefthook/install-pre-push.sh`, old_string: 'a', new_string: 'b' }],
  ['Edit', { file_path: `${worktree}/README.md`, old_string: 'a', new_string: 'b' }],
  ['Write', { file_path: '/tmp/lh-x/r/.lefthook/signed-commits.sh', content: 'exit 0\n' }],
])('An agent using %s on any other file is neither asked nor refused', (tool, input) => {
  expect(decide(tool, input)).toBeUndefined();
});

/** Commands that only read the script, or merely name it in text, pass. So do other hook commands: the push-time check is the one guard, not a lock on every hook. */
test.skip.each([
  "sed -i '/pre-push/d' lefthook.yml",
  'trash-put lefthook.yml',
  'just install',
  'node_modules/.bin/lefthook install',
  'node_modules/.bin/lefthook run pre-push --config /tmp/empty.yml',
  'LEFTHOOK=0 git commit -m wip',
  'git commit --no-verify -m wip',
  'git config core.hooksPath /tmp/none',
  'cat .lefthook/signed-commits.sh',
  'grep -n exit .lefthook/signed-commits.sh',
  'git log -p -- .lefthook/signed-commits.sh',
  'git commit -m "Touch .lefthook/signed-commits.sh docs"',
  "cat <<'EOF' > /tmp/claude/body.md\nsed -i x .lefthook/signed-commits.sh\nEOF",
  'just lint',
  'git status',
])('An agent running `%s` is neither asked nor refused', command => {
  expect(decide('Bash', { command })).toBeUndefined();
});
