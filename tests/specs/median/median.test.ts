import { describe, expect, test } from 'vitest';
import { medians, meetsTarget, report } from '../../../.github/scripts/median.mjs';

const file = (name: string, ...durations: (number | undefined)[]) => ({
  name,
  assertionResults: durations.map(duration => ({ duration, status: duration === undefined ? 'skipped' : 'passed' })),
});

const shards = [
  { testResults: [file('/repo/tests/specs/twilight-factory/basic.test.ts', 3000, 1500), file('/repo/tests/specs/gh/gh.test.ts', 10, 20, undefined)] },
  { testResults: [file('/repo/tests/specs/twilight-factory/pr-pane/pr-pane.test.ts', 2500)] },
];

describe('The median spec time', () => {
  test('It takes the median across every shard, apart from skipped tests', () => {
    expect(medians(shards)).toEqual({ all: { count: 5, median: 1500 }, tf: { count: 3, median: 2500 } });
  });

  test("It reports each median against Kevin's 1s target", () => {
    expect(report(medians(shards))).toEqual([
      'all specs: median 1500ms over 5 tests, target under 1000ms: 500ms over',
      'specs that start tf: median 2500ms over 3 tests, target under 1000ms: 1500ms over',
    ]);
  });

  test('It says when the target is met', () => {
    expect(report(medians([{ testResults: [file('/repo/tests/specs/twilight-factory/basic.test.ts', 400, 900)] }]))[1]).toBe(
      'specs that start tf: median 650ms over 2 tests, target under 1000ms: met',
    );
  });

  test('It fails the run when either median is at or over 1s (#453)', () => {
    expect(meetsTarget(medians(shards))).toBe(false);
    expect(meetsTarget(medians([{ testResults: [file('/repo/tests/specs/twilight-factory/basic.test.ts', 400, 900), file('/repo/tests/specs/gh/gh.test.ts', 10)] }]))).toBe(true);
    expect(meetsTarget(medians([{ testResults: [file('/repo/tests/specs/twilight-factory/basic.test.ts', 400, 1000, 1200)] }]))).toBe(false);
  });

  test('It fails the run when no spec reported a time', () => {
    expect(meetsTarget(medians([]))).toBe(false);
  });
});
