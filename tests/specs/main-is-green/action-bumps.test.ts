import { describe, expect, test } from 'vitest';
import { harnessChangesOf } from '../../../.github/scripts/main-is-green.mjs';

const file = (patch: string, filename = '.github/workflows/tests.yml', status = 'modified') => ({ filename, status, patch });

const bump = `@@ -43,7 +43,7 @@ jobs:
           node-version: 24
       - uses: ./.github/actions/setup-tests
-      - uses: actions/cache/restore@v4
+      - uses: actions/cache/restore@v5
         with:
           path: .cache/test-durations
@@ -135,7 +135,7 @@ jobs:
       - if: github.ref == 'refs/heads/main'
-        uses: actions/cache/save@v4
+        uses: actions/cache/save@v5
         with:`;

describe('A harness change that only bumps action versions does not count as one', () => {
  test('a tests.yml change whose only edits are uses: version bumps is not a harness change', () => {
    expect(harnessChangesOf([file(bump)])).toEqual([]);
  });

  test('a tests.yml change that edits anything beyond a uses: version still counts', () => {
    const patch = `@@ -43,7 +43,7 @@ jobs:
-      - uses: actions/cache/restore@v4
+      - uses: actions/cache/restore@v5
-        run: just test
+        run: just test tests/specs/one.test.ts`;
    expect(harnessChangesOf([file(patch)])).toEqual(['.github/workflows/tests.yml']);
  });

  test('swapping one action for another still counts', () => {
    const patch = `@@ -1,1 +1,1 @@
-      - uses: actions/cache/restore@v4
+      - uses: someone/else@v5`;
    expect(harnessChangesOf([file(patch)])).toEqual(['.github/workflows/tests.yml']);
  });

  test('a harness file with no patch to read still counts', () => {
    expect(harnessChangesOf([{ filename: 'tests/vitest.config.ts', status: 'modified' }])).toEqual(['tests/vitest.config.ts']);
  });

  test('code outside the harness never counts', () => {
    expect(harnessChangesOf([file('@@ -1 +1 @@\n-a\n+b', 'packages/gh/src/index.ts')])).toEqual([]);
  });
});
