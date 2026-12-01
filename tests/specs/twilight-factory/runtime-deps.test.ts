import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const manifest = JSON.parse(readFileSync(new URL('../../../packages/twilight-factory/package.json', import.meta.url), 'utf8'));

test('tf does not ship the TypeScript compiler as a runtime dependency', () => {
  expect(Object.keys(manifest.dependencies)).not.toContain('typescript');
});
