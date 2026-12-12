/**
 * A tf agent commits through the pre-commit hook, which formats and lints every commit, since CI runs no lint (#1833). The mod's
 * guard refuses a commit that skips it, plainly or inside another shell, and lets through text that only names the flags (#1256,
 * #2083). Driven through Claude Code with the mod loaded, so the mod's own guard is the one checked (#2370).
 */
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { guardSession, MAIN, ranElsewhere, verdict } from './worker-guard-session.ts';

const skips = [
  'git commit --no-verify -m "done"',
  'git commit -m "done" --no-verify',
  'git commit -n -m "done"',
  'git commit -anm "done"',
  'git -C sub commit -n -m "done"',
  'git add . && git commit --no-verify -m "done"',
  'LEFTHOOK=0 git commit -m "done"',
  'LEFTHOOK=false git commit -m "done"',
  'LEFTHOOK="0" git commit -m "done"',
  'export LEFTHOOK=0; git commit -m "done"',
  'env LEFTHOOK=false git commit -m "done"',
  "bash -c 'git commit --no-verify -m done'",
  'sh -c "git commit -n -m done"',
  'eval "git commit --no-verify -m done"',
  'bash -c "LEFTHOOK=0 git commit -m done"',
  // biome-ignore lint/security/noSecrets: a shell command that names LEFTHOOK, not a secret.
  "bash <<'EOF'\nexport LEFTHOOK=false\ngit commit -m done\nEOF",
];

const content = [
  'git commit -m "Deny git commit --no-verify and -n"',
  // biome-ignore lint/security/noSecrets: a shell command that names LEFTHOOK, not a secret.
  "git commit -m 'Deny LEFTHOOK=0 and LEFTHOOK=false'",
  'git commit -F - <<EOF\nDeny git commit --no-verify and LEFTHOOK=0\nEOF',
  'echo "LEFTHOOK=0 skips the hook" > notes.txt',
  'grep -rn -- "--no-verify" AGENTS.md',
  'git log -n 3',
  'git commit -m "done"',
  // biome-ignore lint/security/noSecrets: a shell command that names LEFTHOOK, not a secret.
  'bash -c \'git commit -m "Deny --no-verify and LEFTHOOK=0"\'',
  "cat > notes.md <<'EOF'\ngit commit --no-verify\nEOF",
];

/**
 * A general-purpose agent named `issue #91` runs each command in turn. Every way of skipping the hook is refused: `--no-verify`,
 * `-n` alone or in a flag cluster, LEFTHOOK set to 0 or false inline or exported, and each of those inside `bash -c`, `sh -c`,
 * `eval` or a heredoc fed to bash (#1833, #2083). A commit message, a written file or a search that only names them, and ordinary
 * commands like `git log -n`, run (#1256).
 */
test.skip('The mod refuses a tf agent a commit that skips the pre-commit hook, and nothing that only names it', async ({ terminal }) => {
  const outcomes = await guardSession(terminal, [
    { agent: 'issue #91', prompt: 'Work on issue #91.' },
    ...[...skips, ...content].map(bash => ({ bash })),
    { text: 'Done.' },
  ]);
  expect(ranElsewhere(outcomes, 'Work on issue #91.', MAIN)).toEqual([]);
  expect(outcomes.map(outcome => [outcome.command, verdict(outcome, 'pre-commit hook')])).toEqual([
    ...skips.map(command => [command, 'refused']),
    ...content.map(command => [command, 'ran']),
  ]);
}, 180_000);
