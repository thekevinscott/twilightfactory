import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';
import { buildTemplates } from './fixture-templates.ts';

const CLI = fileURLToPath(new URL('../packages/twilight-factory/dist/cli.js', import.meta.url));

// Copied git fixtures' templates are built once a run here, for every test to copy (#3743).
let templates: string | undefined;

// Review servers share one folder of prebuilt page libraries. Several that start before it exists each build it, and
// one can delete another's finished build under a page that is loading it, so that page never reads /api/pane (#3644, #3647).
// One server builds it here, before any spec starts its own; it prints its URL only once the build is in place.
export const setup = async (project: TestProject) => {
  templates = mkdtempSync(path.join(tmpdir(), 'tf-templates-'));
  project.provide('fixtureTemplates', buildTemplates(templates));
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-review-warm-'));
  execFileSync('git', ['init', '-q'], { cwd });
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const child = spawn('node', [CLI, 'review-server'], {
    cwd,
    env: { ...process.env, NODE_ENV: process.env.NODE_ENV ?? 'test' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', chunk => {
        if (String(chunk).includes('\n')) {
          resolve();
        }
      });
      child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
    });
  } finally {
    child.kill('SIGKILL');
    rmSync(cwd, { recursive: true, force: true });
  }
};

export const teardown = () => {
  if (templates !== undefined) {
    rmSync(templates, { recursive: true, force: true });
  }
};
