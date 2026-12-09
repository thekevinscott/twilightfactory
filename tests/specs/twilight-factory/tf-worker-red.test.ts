/** tf-worker's guard asks whether a staged spec was seen to fail before it lets the commit through (#924). */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const repo = (...files: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-worker-red-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  for (const file of files) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), 'x\n');
    spawnSync('git', ['add', file], { cwd: dir });
  }
  return dir;
};

const run = (cwd: string, command: string) =>
  spawnSync('node', [guard], {
    cwd,
    input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }),
    encoding: 'utf8',
  });

const spec = 'tests/specs/foo/bar.test.ts';

/**
 * A commit that stages a spec without a `Red:` section is stopped with a question, whether the message comes from `-m`, a heredoc or
 * `$(cat ...)`.
 */
test.each([
  'git commit -m "Add the spec"',
  'git commit -m "Add the spec" -m "It checks bar."',
  `git commit -F - <<'EOF'\nAdd the spec\n\nIt checks bar.\nEOF`,
  `git commit -m "$(cat <<'EOF'\nAdd the spec\n\nIt checks bar.\nEOF\n)"`,
])('The guard asks about a staged spec with no Red: in %s', command => {
  const { status, stderr } = run(repo(spec), command);
  expect(status).toBe(2);
  expect(stderr).toContain('Did you watch it fail on its assertion?');
  expect(stderr).toContain('Red:');
});

/** The guard reads a message file the same way, so `-F msg.txt` can't skip the check. */
test('The guard reads the message from -F <file>', () => {
  const dir = repo(spec);
  writeFileSync(join(dir, 'msg.txt'), 'Add the spec\n\nIt checks bar.\n');
  expect(run(dir, 'git commit -F msg.txt').status).toBe(2);
  writeFileSync(join(dir, 'msg.txt'), 'Add the spec\n\nRed: bar.test.ts\n  expected 1 to be 2\n');
  expect(run(dir, 'git commit -F msg.txt').status).toBe(0);
});

/** A `Red:` section, or a commit with no inline message such as a plain `git commit` or `--amend --no-edit`, goes through. */
test.each([
  'git commit -m "Add the spec" -m "Red: bar.test.ts fails: expected 1 to be 2"',
  `git commit -F - <<'EOF'\nAdd the spec\n\nRed: bar.test.ts\n  expected 1 to be 2\nEOF`,
  `git commit -m "$(cat <<'EOF'\nAdd the spec\n\nRed: docs only, no behaviour to test.\nEOF\n)"`,
  'git commit',
  'git commit --amend --no-edit',
])('The guard trusts a staged spec in %s', command => {
  expect(run(repo(spec), command).status).toBe(0);
});

/** Only specs under `tests/specs/` count. Source and helper files commit freely. */
test('The guard lets a commit with no staged spec through', () => {
  expect(run(repo('src/bar.ts', 'tests/helpers/x.ts'), 'git commit -m "Fix bar"').status).toBe(0);
});

const unstaged = (file: string, existing: boolean) => {
  const dir = repo(...(existing ? [file] : ['README.md']));
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base'], { cwd: dir });
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), 'y\n');
  return dir;
};

/** A spec staged by `git add` in the same command is caught too, new or already tracked, and passes once the message has `Red:`. */
test.each([
  [`git add ${spec} && git commit -m "Add the spec"`, false],
  [`git add ${spec} && git commit -m "Change the spec"`, true],
  ['git add -A && git commit -m "Add the spec"', false],
  ['git add -A && git commit -m "Change the spec"', true],
])('The guard asks about a spec added in the same command: %s (tracked: %s)', (command, existing) => {
  const dir = unstaged(spec, existing);
  expect(run(dir, command).status).toBe(2);
  expect(run(dir, command.replace(/"$/, '" -m "Red: bar.test.ts: expected 1 to be 2"')).status).toBe(0);
});
