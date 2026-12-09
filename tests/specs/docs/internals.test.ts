/**
 * The internals section of the docs site, built from a fixture tests folder so the spec doesn't depend on the real suite (#1526).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const docs = path.join(root, 'packages/docs');
const blob = 'https://github.com/thekevinscott/twilightfactory/blob/main/tests';

const specs: Record<string, string> = {
  'specs/main-is-green/gate.test.ts': `
import { describe, it, test } from 'vitest';
describe('The gate', () => {
  it('fails while main is failing', () => {});
  test.skip('passes a run-ci pull request', () => {});
});
test('reads the last run', () => {});
`,
  'specs/twilight-factory/review/flag.test.ts': `
import { test } from 'vitest';
test('A flag lands in .tf/review', { timeout: 1 }, () => {});
`,
  'budget/launch.test.ts': `
import { test } from 'vitest';
test('tf launches in under a second', () => {});
`,
};

const pages: Record<string, string[]> = {
  'main-is-green/gate': ['The gate', 'fails while main is failing', 'passes a run-ci pull request', 'reads the last run'],
  'twilight-factory/review/flag': ['A flag lands in .tf/review'],
  'budget/launch': ['tf launches in under a second'],
};

/** Each spec file gets one page at its folder path, with its describes and tests in source order and a link to the file on GitHub. The pages link to each other by folder. */
test('The docs site has an internals page per spec, grouped by its folder, listing its tests in order', { timeout: 120_000 }, () => {
  const tests = mkdtempSync(path.join(tmpdir(), 'tf-docs-specs-'));
  for (const [file, source] of Object.entries(specs)) {
    mkdirSync(path.dirname(path.join(tests, file)), { recursive: true });
    writeFileSync(path.join(tests, file), source);
  }
  const out = mkdtempSync(path.join(tmpdir(), 'tf-docs-'));
  execFileSync(path.join(docs, 'node_modules/.bin/vitepress'), ['build', '--outDir', out], {
    cwd: docs,
    stdio: 'pipe',
    env: { ...process.env, TF_DOCS_TESTS: tests },
  });

  const sources: Record<string, string> = {
    'main-is-green/gate': 'specs/main-is-green/gate.test.ts',
    'twilight-factory/review/flag': 'specs/twilight-factory/review/flag.test.ts',
    'budget/launch': 'budget/launch.test.ts',
  };
  for (const [page, names] of Object.entries(pages)) {
    const file = path.join(out, 'internals', `${page}.html`);
    expect(existsSync(file), page).toBe(true);
    const html = readFileSync(file, 'utf8');
    const positions = names.map(name => html.indexOf(name));
    for (const [i, at] of positions.entries()) {
      expect(at, names[i]).toBeGreaterThan(-1);
    }
    expect(positions, page).toEqual([...positions].sort((a, b) => a - b));
    expect(html, page).toContain(`${blob}/${sources[page]}`);
  }

  const index = readFileSync(path.join(out, 'internals', 'main-is-green', 'gate.html'), 'utf8');
  expect(index).toContain('href="/internals/twilight-factory/review/flag.html"');
  expect(index).toContain('href="/internals/budget/launch.html"');
  expect(index).toContain('twilight-factory/review');
});
