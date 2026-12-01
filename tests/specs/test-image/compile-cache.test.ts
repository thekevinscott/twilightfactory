import { execFileSync } from 'node:child_process';
import { constants } from 'node:module';
import { expect, test } from 'vitest';

// Node, corepack and pnpm cache compiled code under the shared tmpdir by default (#274).
test("Node's default compile cache can be turned on in the test image", () => {
  const status = execFileSync(process.execPath, ['-p', "require('node:module').enableCompileCache().status"], { encoding: 'utf8' });
  expect(Number(status)).toBe(constants.compileCacheStatus.ENABLED);
});
