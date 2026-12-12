/**
 * The pre-commit hook on a merge commit (#1979). Train merges never run the hook, so main can hold files that break a
 * rule, and merging main into a branch must not fail on them.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const preCommit = parse(readFileSync(`${root}lefthook.yml`, 'utf8'))['pre-commit']?.commands?.biome;

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  }
  return result.stdout;
};

const hook = (cwd: string) => {
  const staged = git(cwd, 'diff', '--cached', '--name-only').trim().split('\n').join(' ');
  return spawnSync('bash', ['-c', String(preCommit?.run).replace('{staged_files}', staged)], { cwd, encoding: 'utf8' });
};

/** On a merge, the hook passes over a file main brought in that breaks a rule, and still fails on the branch's own file. */
test.skip("A merge commit's hook lints only the files the branch changes", () => {
  const repo = mkdtempSync(join(tmpdir(), 'lint-merge-'));
  try {
    symlinkSync(`${root}node_modules`, join(repo, 'node_modules'));
    cpSync(`${root}.lefthook`, join(repo, '.lefthook'), { recursive: true });
    writeFileSync(join(repo, 'biome.json'), '{}\n');
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
    writeFileSync(join(repo, 'base.ts'), 'export const base = 1;\n');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'checkout', '-q', '-b', 'branch');
    writeFileSync(join(repo, 'own.ts'), 'export const own = 1;\n');
    git(repo, 'add', 'own.ts');
    git(repo, 'commit', '-q', '-m', 'own');
    git(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, 'from-main.ts'), 'export const fromMain = () => {\n  debugger;\n};\n');
    git(repo, 'add', 'from-main.ts');
    git(repo, 'commit', '-q', '-m', 'main breaks a rule');
    git(repo, 'checkout', '-q', 'branch');
    git(repo, 'merge', '-q', '--no-commit', '--no-ff', 'main');

    const clean = hook(repo);
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);

    writeFileSync(join(repo, 'own.ts'), 'export const own = () => {\n  debugger;\n};\n');
    git(repo, 'add', 'own.ts');
    expect(hook(repo).status).not.toBe(0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
