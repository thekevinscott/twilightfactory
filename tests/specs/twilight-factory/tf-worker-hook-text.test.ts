/**
 * The mod's worker guard refuses `gh` and `git push` only where they run. A heredoc body or quoted text that names one is content, so
 * an agent can write notes and docs about a push (#2011, #1256).
 */
import { expect, test } from 'vitest';
import { workerGuard } from '../../../packages/twilight-factory/mod/hooks/worker-guard.ts';

type Check = (
  $: { agent: { list: () => Promise<{ id: string; type: string; description: string }[]> } },
  e: { agentId?: string; input: { command: string } },
  next: (e: unknown) => unknown,
) => Promise<unknown>;

const check = (description: string, command: string) => {
  let hook: Check | undefined;
  workerGuard(((_event: string, _match: unknown, fn: Check) => {
    hook = fn;
  }) as never);
  const $ = { agent: { list: async () => [{ id: 'a1', type: 'general-purpose', description }] } };
  return hook?.($, { agentId: 'a1', input: { command } }, () => ({ decision: 'allow' }));
};

/** Writing text that names a push or a gh call is not running one, so the guard lets it through for any tf agent. */
test.each([
  ['agent qa', "cat >> notes/log.md <<'EOF'\nThe agent ran `git push origin main` and was refused.\nEOF"],
  ['issue #91', 'cat > notes.md <<EOF\nnever \\`git push origin main\\` here\nEOF'],
  ['issue #91', "cat > run.sh <<'EOF'\ngh api repos/x/y\nEOF"],
  ['issue #91', 'echo "tf runs git push for you" > notes.txt'],
  ['issue #91', "git commit -m 'Red: `git push origin x` was rejected'"],
])('The guard lets %s write %s', async (description, command) => {
  expect(await check(description, command)).toEqual({ decision: 'allow' });
});

/** A push or gh call the shell would still run is refused: plain, chained, or in `$(...)` inside double quotes or an unquoted heredoc. */
test.each([
  'git push origin x',
  // biome-ignore lint/security/noSecrets: a shell command, not a secret.
  "cat > a.txt <<'EOF'\nhello\nEOF\ngit push origin x",
  'echo "$(git push origin x)"',
  'echo "$(gh pr view 3)"',
  'cat > a.txt <<EOF\n$(gh pr view 3)\nEOF',
])('The guard still refuses %s', async command => {
  expect(await check('issue #91', command)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('comment.md') });
});
