/**
 * The worker guards' other checks read a command with the same bash parser as the gh and push check (#2083): a subagent's test run,
 * a commit that skips the pre-commit hook, a spec committed without `Red:`, and a reset over unpushed work are refused inside
 * `bash -c`, `eval` or a heredoc fed to a shell too. Quoted text and heredoc bodies that are only written stay content (#1256, #2011).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { workerGuard } from '../../../packages/twilight-factory/mod/hooks/worker-guard.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

interface Agent {
  id: string;
  type: string;
  description: string;
  parentId?: string;
}
type Check = (
  $: { agent: { list: () => Promise<Agent[]> } },
  e: { agentId?: string; input: { command: string } },
  next: (e: unknown) => unknown,
) => Promise<unknown>;

const agents: Agent[] = [
  { id: 'a1', type: 'general-purpose', description: 'issue #91' },
  { id: 'a2', type: 'general-purpose', description: 'helper', parentId: 'a1' },
];

const modHook = (agentId: string, command: string) => {
  let hook: Check | undefined;
  workerGuard(((_event: string, _match: unknown, fn: Check) => {
    hook = fn;
  }) as never);
  return hook?.({ agent: { list: async () => agents } }, { agentId, input: { command } }, () => ({ decision: 'allow' }));
};

const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

const commit = (dir: string, file: string) => {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, 'add', file);
  git(dir, 'commit', '-qm', `Add ${file}`);
};

// A clone on issue-12 with one commit past main that tf has not pushed, and a spec staged for the next commit.
const worktree = () => {
  const base = mkdtempSync(join(tmpdir(), 'tf-worker-nested-'));
  const origin = join(base, 'origin.git');
  const dir = join(base, 'work');
  git(base, 'init', '-q', '--bare', origin);
  git(base, 'clone', '-q', origin, dir);
  commit(dir, 'README.md');
  git(dir, 'push', '-q', 'origin', 'HEAD:main');
  git(dir, 'checkout', '-qb', 'issue-12');
  commit(dir, 'local.ts');
  mkdirSync(join(dir, 'tests/specs/foo'), { recursive: true });
  writeFileSync(join(dir, 'tests/specs/foo/bar.test.ts'), 'x\n');
  git(dir, 'add', 'tests/specs/foo/bar.test.ts');
  return dir;
};

const workerHook = (command: string) => {
  const cwd = worktree();
  return spawnSync('node', [guard], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' });
};

/** The mod's guard: a subagent's test run and a commit that skips the hook. */
describe("The mod's worker guard", () => {
  /** A subagent runs no tests, however the run is wrapped. */
  test.each(['bash -c "just test"', "sh -c 'cd sub && pnpm vitest run'", 'eval "just test -t x"', "bash <<'EOF'\njust test\nEOF", 'env CI=1 just test'])(
    'A subagent may not run %s',
    async command => {
      expect(await modHook('a2', command)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('fixer') });
    },
  );

  /** Text that only names a test run is content. */
  test.each(['echo "just test"', "cat > run.sh <<'EOF'\njust test\nEOF", 'bash -c "echo \'just test\'"'])('A subagent may run %s', async command => {
    expect(await modHook('a2', command)).toEqual({ decision: 'allow' });
  });

  /** A commit that skips the pre-commit hook is refused inside another shell or eval too. */
  test.each([
    "bash -c 'git commit --no-verify -m done'",
    'sh -c "git commit -n -m done"',
    'eval "git commit --no-verify -m done"',
    'bash -c "LEFTHOOK=0 git commit -m done"',
    // biome-ignore lint/security/noSecrets: a shell command, not a secret.
    "bash <<'EOF'\nexport LEFTHOOK=false\ngit commit -m done\nEOF",
  ])('A tf agent may not run %s', async command => {
    expect(await modHook('a1', command)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('pre-commit hook') });
  });

  /** A nested commit message that names the flags is content. */
  test.each([
    // biome-ignore lint/security/noSecrets: a commit message that names the variable, not a secret.
    'bash -c \'git commit -m "Deny --no-verify and LEFTHOOK=0"\'',
    "cat > notes.md <<'EOF'\ngit commit --no-verify\nEOF",
  ])('A tf agent may run %s', async command => {
    expect(await modHook('a1', command)).toEqual({ decision: 'allow' });
  });
});

/** tf-worker's own guard: the `Red:` question and a reset over unpushed work. */
describe("tf-worker's guard", () => {
  /** A staged spec committed without `Red:` from inside another shell still gets the question. */
  test.each([`bash -c 'git commit -m "Add the spec"'`, `eval 'git commit -m "Add the spec"'`])('It asks about the spec in %s', command => {
    const { status, stderr } = workerHook(command);
    expect(stderr).toContain('Did you watch it fail on its assertion?');
    expect(status).toBe(2);
  });

  /** With `Red:`, the nested commit goes through. */
  test(`It trusts bash -c 'git commit -m "Red: it failed"'`, () => {
    expect(workerHook(`bash -c 'git commit -m "Add the spec" -m "Red: it failed"'`).status).toBe(0);
  });

  /** A reset that drops the unpushed commit is refused inside another shell. */
  test.each(["bash -c 'git reset --hard HEAD~1'", 'sh -c "git reset --soft HEAD^"'])('It refuses %s', command => {
    const { status, stderr } = workerHook(command);
    expect(stderr).toContain('not pushed yet');
    expect(status).toBe(2);
  });

  /** A reset only written into a script is content. */
  test("It lets cat > undo.sh <<'EOF' git reset --hard HEAD~1 through", () => {
    expect(workerHook("cat > undo.sh <<'EOF'\ngit reset --hard HEAD~1\nEOF").status).toBe(0);
  });
});
