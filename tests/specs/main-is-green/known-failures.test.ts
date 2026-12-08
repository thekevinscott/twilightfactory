import { describe, expect, test } from 'vitest';
import { decide } from '../../../.github/scripts/main-is-green.mjs';

const run = (status: string, conclusion: string | null = null) => ({ status, conclusion, html_url: 'https://example.com/run' });
const red = run('completed', 'failure');

// #1701: no partial fixes. A run-ci pull request merges only once its own run passed in full.
describe('A run-ci pull request whose own run fails only what main fails', () => {
  test('the gate fails, even with no failure beyond main last run', () => {
    expect(decide({ optedIn: true, ownRun: red, mainRun: red, newFailures: [] })).toMatchObject({ pass: false, dispatch: false });
  });

  test('the gate fails on a timed out run that fails only what main fails', () => {
    const timedOut = run('completed', 'timed_out');
    expect(decide({ optedIn: true, ownRun: timedOut, mainRun: timedOut, newFailures: [] })).toMatchObject({ pass: false });
  });
});
