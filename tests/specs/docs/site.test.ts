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
  'packages/twilight-factory/docs/context.html': 'The philosophy',
  'packages/state-machines/system/README.html': 'System',
  'packages/state-machines/issue/README.html': 'Issue',
  'packages/state-machines/pull-request/README.html': 'Pull',
  'packages/state-machines/agent/README.html': 'Agent',
  'packages/state-machines/scheduled/README.html': 'Scheduled',
  'packages/gh/README.html': 'gh',
  'flags.html': 'comment.toml',
};

test('The docs site builds with its main pages', { timeout: 120_000 }, () => {
  const out = mkdtempSync(path.join(tmpdir(), 'tf-docs-'));
  execFileSync(path.join(docs, 'node_modules/.bin/vitepress'), ['build', '--outDir', out], { cwd: docs, stdio: 'pipe' });
  for (const [page, text] of Object.entries(pages)) {
    const file = path.join(out, page);
    expect(existsSync(file), page).toBe(true);
    expect(readFileSync(file, 'utf8'), page).toContain(text);
  }
});

test('The docs site publishes only from a main commit whose tests passed', () => {
  const file = path.join(root, '.github/workflows/docs.yml');
  expect(existsSync(file)).toBe(true);
  const workflow = parse(readFileSync(file, 'utf8'));
  expect(workflow.on).toEqual({ workflow_run: { workflows: ['Tests'], types: ['completed'], branches: ['main'] } });
  const jobs = Object.values(workflow.jobs) as { if?: string }[];
  expect(jobs[0].if).toContain("github.event.workflow_run.conclusion == 'success'");
});
