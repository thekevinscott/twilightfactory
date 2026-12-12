/**
 * The mod's worker guard refuses `gh` and `git push` only where they run. A heredoc body or quoted text that names one is content, so
 * an agent can write notes and docs about a push (#2011, #1256). A call wrapped in another shell, `eval`, a heredoc fed to a shell
 * or a wrapper command still runs, so it is still refused (#2070). Driven through Claude Code with the mod loaded, so the mod's own
 * guard is the one checked (#2370).
 */
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { guardSession, MAIN, ranElsewhere, verdict } from './worker-guard-session.ts';

// The refusal names comment.md, where an agent writes what it would have said on GitHub.
const NO_GH = /no gh and no git push.*comment\.md/s;

const runs = [
  'git push origin x',
  // biome-ignore lint/security/noSecrets: a shell command, not a secret.
  "cat > a.txt <<'EOF'\nhello\nEOF\ngit push origin x",
  'echo "$(git push origin x)"',
  'echo "$(gh pr view 3)"',
  'cat > a.txt <<EOF\n$(gh pr view 3)\nEOF',
  'bash -c "gh pr list"',
  "sh -c 'git push origin x'",
  'bash -lc "cd sub && gh api repos/x/y"',
  'bash -c "bash -c \'gh pr list\'"',
  'eval "gh pr list"',
  "bash <<'EOF'\ngh pr list\nEOF",
  "bash <<< 'git push origin x'",
  'env GH_TOKEN=x gh pr list',
  'command gh pr list',
  'timeout 30 git push origin x',
  'echo 3 | xargs gh pr view',
  '\\gh pr list',
];

const content = [
  'cat > notes.md <<EOF\nnever \\`git push origin main\\` here\nEOF',
  "cat > run.sh <<'EOF'\ngh api repos/x/y\nEOF",
  'echo "tf runs git push for you" > notes.txt',
  "git commit -m 'Red: `git push origin x` was rejected'",
  'bash -c "echo \'gh pr list\'"',
  'bash -c \'git commit -m "never git push"\'',
  'cat > run.sh <<\'EOF\'\nbash -c "gh pr list"\nEOF',
  'grep -rn "bash -c gh" docs',
];

/**
 * A general-purpose agent named `issue #91` runs each command in turn. A push or gh call the shell would run is refused: plain,
 * chained, in `$(...)` inside double quotes or an unquoted heredoc (#2011), or inside `bash -c`, `eval`, a heredoc or here-string
 * fed to a shell, `env`, `command`, `timeout` or `xargs` (#2070). Text that only names one, even inside a nested shell or a written
 * script, runs (#1256).
 */
test.skip('The mod refuses a tf agent gh and git push where they run, and lets text that names them through', async ({ terminal }) => {
  const outcomes = await guardSession(terminal, [
    { agent: 'issue #91', prompt: 'Work on issue #91.' },
    ...[...runs, ...content].map(bash => ({ bash })),
    { text: 'Done.' },
  ]);
  expect(ranElsewhere(outcomes, 'Work on issue #91.', MAIN)).toEqual([]);
  expect(outcomes.map(outcome => [outcome.command, verdict(outcome, NO_GH)])).toEqual([
    ...runs.map(command => [command, 'refused']),
    ...content.map(command => [command, 'ran']),
  ]);
}, 180_000);
