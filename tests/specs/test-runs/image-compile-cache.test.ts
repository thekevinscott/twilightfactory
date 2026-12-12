/**
 * Node's compile cache in the test image (#274).
 */
import { execFileSync } from 'node:child_process';
import { constants } from 'node:module';
import { expect, test } from 'vitest';

/** Node, corepack and pnpm cache compiled code under the shared tmpdir by default (#274). The cache must be possible to turn on in the image, or each launch compiles again. */
test.skip("Node's default compile cache can be turned on in the test image", () => {
  const status = execFileSync(process.execPath, ['-p', "require('node:module').enableCompileCache().status"], { encoding: 'utf8' });
  expect(Number(status)).toBe(constants.compileCacheStatus.ENABLED);
});
