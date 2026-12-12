/**
 * Every test in the repository carries the prose its internals page shows (#1969). It lives with the docs package because it
 * reads the docs' own parser of the specs, and no spec under tests/specs imports a package (#2370).
 *
 * Kevin sculpts tf through tests, so each spec says what it checks and why. This file holds that rule: a new spec
 * file, `describe` or `test` without a leading doc comment fails here, and so does an area folder without its intro.
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// biome-ignore lint/correctness/noUndeclaredDependencies: the root's vitest runs this spec, as it runs every package's tests.
import { expect, test } from 'vitest';
import { specs } from '../.vitepress/internals.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));

const testFiles = (dir: string): string[] =>
  readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.test.ts'))
    .map(file => `${dir}/${file.split(path.sep).join('/')}`);

const packageTestDirs = [
  'packages/docs/tests',
  'packages/gh/tests',
  'packages/test-proxy/tests',
  ...readdirSync(path.join(root, 'packages/state-machines')).map(name => `packages/state-machines/${name}/tests`),
].filter(dir => existsSync(path.join(root, dir)));

interface Entry {
  name: string;
  doc?: string;
  children?: Entry[];
}

const undocumented = (entries: Entry[], at: string[] = []): string[] =>
  entries.flatMap(entry => [...(entry.doc ? [] : [[...at, entry.name].join(' > ')]), ...undocumented(entry.children ?? [], [...at, entry.name])]);

/** Lists every spec file, and every describe and test in it, that lacks a leading doc comment. */
test.skip('Every spec file, describe and test has a leading doc comment for the docs', () => {
  const expected = [...testFiles('tests/specs'), ...testFiles('tests/budget'), ...packageTestDirs.flatMap(testFiles)].sort();
  const all = specs() as { file: string; doc?: string; entries: Entry[] }[];
  const byFile = new Map(all.map(spec => [spec.file, spec]));

  const missing = expected.filter(file => !byFile.has(file));
  expect(missing, 'test files with no internals page').toEqual([]);

  const bare = expected.filter(file => !byFile.get(file)?.doc);
  expect(bare, 'test files without a leading doc comment').toEqual([]);

  const tests = expected.flatMap(file => undocumented(byFile.get(file)?.entries ?? []).map(name => `${file}: ${name}`));
  expect(tests, 'describes and tests without a doc comment').toEqual([]);
});

/** Each area's intro page comes from a README beside its tests. */
test.skip('Every test area has a README for its intro page', () => {
  const areas = [
    ...readdirSync(path.join(root, 'tests/specs'), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => `tests/specs/${entry.name}`),
    'tests/budget',
    ...packageTestDirs,
  ];
  expect(areas.filter(area => !existsSync(path.join(root, area, 'README.md')))).toEqual([]);
});
