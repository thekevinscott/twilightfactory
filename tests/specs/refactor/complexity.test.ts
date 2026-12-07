import { describe, expect, test } from 'vitest';
import { isSource, report, scores } from '../../../.github/scripts/complexity.mjs';

const diagnostic = (path: string, line: number, score: number) => ({
  category: 'lint/complexity/noExcessiveCognitiveComplexity',
  message: `Excessive complexity of ${score} detected (max: 1).`,
  location: { path, start: { line, column: 1 } },
});

describe('The complexity measure', () => {
  test('It counts only non-test code', () => {
    expect(isSource('packages/state-machines/scheduled/src/scheduled.ts')).toBe(true);
    expect(isSource('packages/twilight-factory/mod/hooks/worker-guard.ts')).toBe(true);
    expect(isSource('.github/scripts/median.mjs')).toBe(true);
    expect(isSource('packages/state-machines/scheduled/tests/scheduled.test.ts')).toBe(false);
    expect(isSource('tests/harness/tf.ts')).toBe(false);
    expect(isSource('src/foo.test.ts')).toBe(false);
    expect(isSource('tests/fixtures/x/y.js')).toBe(false);
    expect(isSource('packages/twilight-factory/dist/index.js')).toBe(false);
    expect(isSource('packages/twilight-factory/mod-types/claude-code/index.d.ts')).toBe(false);
    expect(isSource('agents/qa/sample-repo/seed/index.js')).toBe(false);
    expect(isSource('README.md')).toBe(false);
  });

  test("It reads each function's score from Biome's cognitive complexity rule", () => {
    const json = {
      diagnostics: [
        diagnostic('a.ts', 3, 4),
        { category: 'lint/style/useConst', message: 'x', location: { path: 'a.ts', start: { line: 1, column: 1 } } },
        diagnostic('b.ts', 10, 12),
      ],
    };
    expect(scores(json)).toEqual([
      { path: 'a.ts', line: 3, score: 4 },
      { path: 'b.ts', line: 10, score: 12 },
    ]);
  });

  test('It reports the total first, then the most complex functions', () => {
    expect(
      report([
        { path: 'a.ts', line: 3, score: 4 },
        { path: 'b.ts', line: 10, score: 12 },
      ]),
    ).toEqual(['total 16 over 2 functions', '12 b.ts:10', '4 a.ts:3']);
  });
});
