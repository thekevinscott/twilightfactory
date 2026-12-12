/** tf's runtime dependencies. */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const manifest = JSON.parse(readFileSync(new URL('../../../packages/twilight-factory/package.json', import.meta.url), 'utf8'));

/**
 * tf runs from its built JavaScript, so `typescript` belongs in dev dependencies. As a runtime dependency it adds weight to every
 * install.
 */
test.skip('tf does not ship the TypeScript compiler as a runtime dependency', () => {
  expect(Object.keys(manifest.dependencies)).not.toContain('typescript');
});
