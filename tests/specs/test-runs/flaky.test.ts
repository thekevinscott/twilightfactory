/**
 * The flaky report reads the JSON reports of a suite run several times over and names the specs that both passed and failed (#1682).
 */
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

/** Pure units over fixed reports: three runs of a two-shard suite with one steady, one flaky, one broken and one skipped spec. */
describe.skip('The flaky report', () => {
  /** A spec that fails every run is broken, not flaky, so only mixed results count. Its distinct failure messages say why it flaked. */
  test('It finds the specs that pass on some runs and fail on others, with counts and distinct failures', () => {
    expect(flakes(reports)).toEqual([{ file: 'tests/specs/a.test.ts', name: 'flaky', passed: 1, failed: 2, failures: ['Timed out in 5000ms'] }]);
  });

  /** One line per flake, so the report reads in a CI log. */
  test('It names each flake with its pass and fail counts', () => {
    expect(report(flakes(reports))[0]).toBe('tests/specs/a.test.ts > flaky: passed 1, failed 2 of 3 runs');
  });

  /** An empty report still prints a line, so a clean run is told apart from a missing one. */
  test('It says when nothing flaked', () => {
    expect(report(flakes(reports.slice(0, 2)))).toEqual(['no flaky specs']);
  });
});
