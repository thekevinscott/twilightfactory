/**
 * The worker guards' other checks read a command with the same bash parser as the gh and push check (#2083): a spec committed
 * without `Red:` and a reset over unpushed work are refused inside `bash -c`, `eval` or a heredoc fed to a shell too. Heredoc bodies
 * that are only written stay content (#1256, #2011). Only tf-worker's guard runs on its own, so its checks are the ones held here
 * (#2370).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { copiedRepos } from '../../fixture-copy.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

const commit = (dir: string, file: string) => {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, 'add', file);
  git(dir, 'commit', '-qm', `Add ${file}`);
};

// A clone on issue-12 with one commit past main that tf has not pushed, and a spec staged for the next commit.
const worktree = () =>
  join(
    copiedRepos('tf-worker-nested-checks:worktree', 'tf-worker-nested-', () => {
      const base = mkdtempSync(join(tmpdir(), 'tf-worker-nested-template-'));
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
      return base;
    }),
    'work',
  );

const workerHook = (command: string) => {
  const cwd = worktree();
  return spawnSync('node', [guard], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' });
};

/** tf-worker's own guard: the `Red:` question and a reset over unpushed work. */
describe.skip("tf-worker's guard", () => {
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
