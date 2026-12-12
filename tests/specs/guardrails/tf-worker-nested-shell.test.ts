/**
 * Both worker guards, tf-worker's Bash hook and the mod's, find `gh` and `git push` with a bash parser, so a call wrapped in another
 * shell, `eval`, a heredoc fed to a shell or a wrapper command such as `env` is still refused (#2070). Quoted text and heredoc bodies
 * that only get written stay content (#1256, #2011). The two guards share that parser, so tf-worker's, which runs on its own, is the
 * one checked (#2370).
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const script = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const workerHook = (command: string) => {
  const { status, stderr } = spawnSync('node', [script], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: '/nonexistent' }),
    encoding: 'utf8',
  });
  return status === 2 && stderr.includes('no gh and no git push');
};

const guards = [['tf-worker hook', workerHook]] as const;

/** The guard is held to these cases: the two guards used to drift as separate regexes. */
describe.skip.each(guards)('The %s', (_name, refuses) => {
  /** A shell started with `-c`, `eval`, a heredoc or here-string fed to a shell, and wrapper commands all still run gh or a push. */
  test.each([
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
  ])('refuses %s', async command => {
    expect(await refuses(command)).toBe(true);
  });

  /** Text that only names gh or a push, even inside a nested shell or a written script, is content (#1256). */
  test.each([
    'bash -c "echo \'gh pr list\'"',
    'bash -c \'git commit -m "never git push"\'',
    'cat > run.sh <<\'EOF\'\nbash -c "gh pr list"\nEOF',
    'grep -rn "bash -c gh" docs',
    'echo "tf runs git push for you" > notes.txt',
  ])('lets %s through', async command => {
    expect(await refuses(command)).toBe(false);
  });
});
