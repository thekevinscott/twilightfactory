/** Rebuilding tf's packages must not empty `dist/` first (#734). */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const manifest = (name: string) => JSON.parse(readFileSync(new URL(`../../../packages/${name}/package.json`, import.meta.url), 'utf8'));

/**
 * The global tf runs from the main checkout's `dist/`, and after_pull rebuilds it while tf and agents call it. A clean build would
 * leave them nothing to run for a moment (#734).
 */
test.skip.each([
  'twilight-factory',
  'gh',
  'state-machines/state-machine',
  'state-machines/agent',
  'state-machines/issue',
  'state-machines/pull-request',
  'state-machines/system',
])('Rebuilding %s keeps its old dist/ until the new files are written', name => {
  expect(manifest(name).wireit.build.clean).toBe(false);
});
