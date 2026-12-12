/**
 * Formatting and lint run in the pre-commit hook, not in CI (#1831).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (file: string) => readFileSync(`${root}${file}`, 'utf8');

const preCommit = parse(read('lefthook.yml'))['pre-commit']?.commands?.biome;

/** One fixed format, so two branches' edits to a file differ only where their code does (#1831). The hook writes its fixes and re-stages them. */
test.skip('The pre-commit hook formats staged files and stages the result', () => {
  expect(preCommit?.stage_fixed).toBe(true);
  const path = `packages/twilight-factory/src/format-probe-${process.pid}.ts`;
  writeFileSync(`${root}${path}`, 'export const   probe = (  a:number )=>a+1\n');
  try {
    const result = spawnSync('bash', ['-c', String(preCommit?.run).replace('{staged_files}', path)], { cwd: root, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(read(path)).toBe('export const probe = (a: number) => a + 1;\n');
  } finally {
    rmSync(`${root}${path}`, { force: true });
  }
});

/** Staged CSS and HTML go through Biome like the rest (#1949). */
test.skip('The pre-commit hook formats staged CSS', () => {
  for (const file of ['style.css', 'index.html']) {
    expect(matchesGlob(file, String(preCommit?.glob))).toBe(true);
  }
  const path = `packages/twilight-factory/review-site/format-probe-${process.pid}.css`;
  writeFileSync(`${root}${path}`, '@layer probe{a{color:red}}\n');
  try {
    const result = spawnSync('bash', ['-c', String(preCommit?.run).replace('{staged_files}', path)], { cwd: root, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(read(path)).toBe('@layer probe {\n  a {\n    color: red;\n  }\n}\n');
  } finally {
    rmSync(`${root}${path}`, { force: true });
  }
});

/** The hook formats and lints every commit, so CI spends its time on tests only (#1831). */
test.skip('CI runs no lint', () => {
  for (const file of ['.github/actions/setup-tests/action.yml', '.github/workflows/pr-tests.yml', '.github/workflows/tests.yml']) {
    expect(read(file)).not.toMatch(/just lint|biome/);
  }
});
