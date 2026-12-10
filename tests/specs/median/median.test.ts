/**
 * The median spec time, read from each shard's JSON report and checked against Kevin's 1s target (#268).
 */
import { describe, expect, test } from 'vitest';
import { medians, report } from '../../../.github/scripts/median.mjs';

const file = (name: string, ...durations: (number | undefined)[]) => ({
  name,
  assertionResults: durations.map(duration => ({ duration, status: duration === undefined ? 'skipped' : 'passed' })),
});

const shards = [
  { testResults: [file('/repo/tests/specs/twilight-factory/basic.test.ts', 3000, 1500), file('/repo/tests/specs/gh/gh.test.ts', 10, 20, undefined)] },
  { testResults: [file('/repo/tests/specs/twilight-factory/pr-pane/pr-pane.test.ts', 2500)] },
];

/** Pure units over fixed shard reports. */
describe('The median spec time', () => {
  /** Skipped tests have no duration and would drag the median down. Specs that start tf get their own median, since they are the slow ones. */
  test('It takes the median across every shard, apart from skipped tests', () => {
    expect(medians(shards)).toEqual({ all: { count: 5, median: 1500 }, tf: { count: 3, median: 2500 } });
  });

  /** Each line says how far over the target a median is, so a CI log reads without a calculator. */
  test("It reports each median against Kevin's 1s target", () => {
    expect(report(medians(shards))).toEqual([
      'all specs: median 1500ms over 5 tests, target under 1000ms: 500ms over',
      'specs that start tf: median 2500ms over 3 tests, target under 1000ms: 1500ms over',
    ]);
  });

  /** A median under the target reads as met. */
  test('It says when the target is met', () => {
    expect(report(medians([{ testResults: [file('/repo/tests/specs/twilight-factory/basic.test.ts', 400, 900)] }]))[1]).toBe(
      'specs that start tf: median 650ms over 2 tests, target under 1000ms: met',
    );
  });

  /** Specs that start tf sit in folders named for what they guard, not in one tf folder (#2626). A pure unit beside them still counts only toward the whole suite. */
  test('It counts specs that start tf in every folder that holds them', () => {
    const reports = [
      {
        testResults: [
          file('/repo/tests/specs/merging/train/failed-train.test.ts', 2000),
          file('/repo/tests/specs/oversight/tf-mod-up.test.ts', 1000),
          file('/repo/tests/specs/test-runs/median.test.ts', 5),
        ],
      },
    ];
    expect(medians(reports).tf).toEqual({ count: 2, median: 1500 });
  });
});
