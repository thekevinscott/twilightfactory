/**
 * The docs site builds with VitePress and publishes only from tested commits on main (#1525).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const docs = path.join(root, 'packages/docs');

const pages = {
  'index.html': 'Twilight Factory',
  'how-it-works.html': 'state machines',
};

/** A real build, so a broken config or page fails here and not on deploy. Asset links are absolute because the site is served from the domain root. Empty test and package trees leave out the internals pages, which this spec doesn't check and which made it slow (#2749). */
test('The docs site builds its index and how-it-works pages, served from the domain root', { timeout: 120_000 }, () => {
  const out = mkdtempSync(path.join(tmpdir(), 'tf-docs-'));
  const empty = mkdtempSync(path.join(tmpdir(), 'tf-docs-empty-'));
  execFileSync(path.join(docs, 'node_modules/.bin/vitepress'), ['build', '--outDir', out], {
    cwd: docs,
    stdio: 'pipe',
    env: { ...process.env, TF_DOCS_TESTS: empty, TF_DOCS_PACKAGES: empty },
  });
  for (const [page, text] of Object.entries(pages)) {
    const file = path.join(out, page);
    expect(existsSync(file), page).toBe(true);
    expect(readFileSync(file, 'utf8'), page).toContain(text);
  }
  const index = readFileSync(path.join(out, 'index.html'), 'utf8');
  expect(index).toContain('href="/assets/');
  expect(index).toContain('https://github.com/thekevinscott/twilightfactory/blob/main/packages/state-machines/issue/README.md');
});

/** The site describes main as it is, so it must not publish a commit whose tests failed. */
test('The docs site publishes only from a main commit whose tests passed', () => {
  const file = path.join(root, '.github/workflows/docs.yml');
  expect(existsSync(file)).toBe(true);
  const workflow = parse(readFileSync(file, 'utf8'));
  expect(workflow.on).toEqual({ workflow_run: { workflows: ['Tests'], types: ['completed'], branches: ['main'] } });
  const jobs = Object.values(workflow.jobs) as { if?: string }[];
  expect(jobs[0].if).toContain("github.event.workflow_run.conclusion == 'success'");
});
