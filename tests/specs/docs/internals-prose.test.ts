/**
 * The internals pages carry each spec's prose, read from its doc comments, and group specs by area (#1969).
 *
 * Builds the docs site against a fixture tree of specs and package tests, then reads the built pages, so the prose
 * a reader sees is the prose written beside the test.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const docs = path.join(root, 'packages/docs');
const github = 'https://github.com/thekevinscott/twilightfactory';

const write = (base: string, files: Record<string, string>): void => {
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
    writeFileSync(path.join(base, file), source);
  }
};

/** A built page shows its file's prose, each describe's and test's prose, an area intro, and package tests (#1969). */
test('The internals pages show the prose from each spec file and an intro page per area', { timeout: 120_000 }, () => {
  const tests = mkdtempSync(path.join(tmpdir(), 'tf-docs-prose-tests-'));
  write(tests, {
    'specs/gate/README.md': 'The gate keeps a failing main from merging more work.\n',
    'specs/gate/main.test.ts': `/**
 * Checks the gate on main, so nothing lands on a failing main (#42).
 */
import { describe, test } from 'vitest';

/** The gate's reading of main's last run. */
describe('The gate', () => {
  /** A failing run holds the gate shut, from #43. */
  test('holds while main is failing', () => {});
});
`,
  });
  const packages = mkdtempSync(path.join(tmpdir(), 'tf-docs-prose-packages-'));
  write(packages, {
    'widget/tests/README.md': 'The widget package on its own.\n',
    'widget/tests/spin.test.ts': `/** The widget spins on its own, outside tf. */
import { test } from 'vitest';

/** One spin per call. */
test('spins once', () => {});
`,
  });
  const out = mkdtempSync(path.join(tmpdir(), 'tf-docs-prose-'));
  execFileSync(path.join(docs, 'node_modules/.bin/vitepress'), ['build', '--outDir', out], {
    cwd: docs,
    stdio: 'pipe',
    env: { ...process.env, TF_DOCS_TESTS: tests, TF_DOCS_PACKAGES: packages },
  });

  const spec = readFileSync(path.join(out, 'internals', 'gate', 'main.html'), 'utf8');
  const order = [
    'Checks the gate on main, so nothing lands on a failing main',
    'The gate',
    'reading of main',
    'holds while main is failing',
    'A failing run holds the gate shut',
  ].map(text => spec.indexOf(text));
  expect(
    order.every(at => at > -1),
    String(order),
  ).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(spec).toContain(`${github}/issues/42`);
  expect(spec).toContain(`${github}/issues/43`);

  const area = path.join(out, 'internals', 'gate', 'index.html');
  expect(existsSync(area), 'gate/index.html').toBe(true);
  const intro = readFileSync(area, 'utf8');
  expect(intro).toContain('The gate keeps a failing main from merging more work.');
  expect(intro).toContain('href="/internals/gate/main.html"');
  expect(intro).toContain('Checks the gate on main, so nothing lands on a failing main');

  const widget = path.join(out, 'internals', 'packages', 'widget', 'spin.html');
  expect(existsSync(widget), 'packages/widget/spin.html').toBe(true);
  const page = readFileSync(widget, 'utf8');
  expect(page).toContain('The widget spins on its own, outside tf.');
  expect(page).toContain('One spin per call.');
  expect(page).toContain(`${github}/blob/main/packages/widget/tests/spin.test.ts`);
  const widgetArea = path.join(out, 'internals', 'packages', 'widget', 'index.html');
  expect(existsSync(widgetArea), 'packages/widget/index.html').toBe(true);
  expect(readFileSync(widgetArea, 'utf8')).toContain('The widget package on its own.');
});
