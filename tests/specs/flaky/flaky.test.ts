import { describe, expect, test } from 'vitest';
import { flakes, report } from '../../../.github/scripts/flaky.mjs';

type Outcome = 'passed' | 'failed' | 'skipped';
const file = (name: string, ...results: [string, Outcome, string?][]) => ({
  name,
  assertionResults: results.map(([fullName, status, message]) => ({ fullName, status, failureMessages: message ? [message] : [] })),
});

// One report per shard per iteration; three iterations of a two-shard suite.
const reports = [
  { testResults: [file('/repo/tests/specs/a.test.ts', ['steady', 'passed'], ['flaky', 'passed'])] },
  { testResults: [file('/repo/tests/specs/b.test.ts', ['broken', 'failed', 'Expected 1'], ['skip', 'skipped'])] },
  { testResults: [file('/repo/tests/specs/a.test.ts', ['steady', 'passed'], ['flaky', 'failed', 'Timed out in 5000ms'])] },
  { testResults: [file('/repo/tests/specs/b.test.ts', ['broken', 'failed', 'Expected 1'], ['skip', 'skipped'])] },
  { testResults: [file('/repo/tests/specs/a.test.ts', ['steady', 'passed'], ['flaky', 'failed', 'Timed out in 5000ms'])] },
  { testResults: [file('/repo/tests/specs/b.test.ts', ['broken', 'failed', 'Expected 1'], ['skip', 'skipped'])] },
];

describe('The flaky report', () => {
  test('It finds the specs that pass on some runs and fail on others, with counts and distinct failures', () => {
    expect(flakes(reports)).toEqual([
      { file: 'tests/specs/a.test.ts', name: 'flaky', passed: 1, failed: 2, failures: ['Timed out in 5000ms'] },
    ]);
  });

  test('It names each flake with its pass and fail counts', () => {
    expect(report(flakes(reports))[0]).toBe('tests/specs/a.test.ts > flaky: passed 1, failed 2 of 3 runs');
  });

  test('It says when nothing flaked', () => {
    expect(report(flakes(reports.slice(0, 2)))).toEqual(['no flaky specs']);
  });
});
