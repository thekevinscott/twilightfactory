import { describe, expect, test } from 'vitest';
import { decide, latestFix } from '../../../.github/scripts/main-is-green.mjs';

const run = (status: string, conclusion: string | null = null) => ({ status, conclusion, html_url: 'https://example.com/run' });
const red = run('completed', 'failure');
const pull = (number: number, merged_at: string | null, labels: string[]) => ({ number, merged_at, labels: labels.map(name => ({ name })) });

describe('Main red, but its code is the latest fix pull request, which went green (#498)', () => {
  test('the gate passes when the fix run passed on main head code', () => {
    const result = decide({ optedIn: false, mainRun: red, fix: { number: 494, run: run('completed', 'success') } });
    expect(result).toMatchObject({ pass: true, dispatch: false });
    expect(result.message).toContain('#494');
  });

  test('the gate fails when the fix run failed', () => {
    expect(decide({ optedIn: false, mainRun: red, fix: { number: 494, run: run('completed', 'failure') } })).toMatchObject({ pass: false });
  });

  test('the gate fails while the fix run is going', () => {
    expect(decide({ optedIn: false, mainRun: red, fix: { number: 494, run: run('in_progress') } })).toMatchObject({ pass: false });
  });

  test('the gate fails when the fix has no run', () => {
    expect(decide({ optedIn: false, mainRun: red, fix: { number: 494, run: null } })).toMatchObject({ pass: false });
  });

  test('the gate fails when no fix matches main head code', () => {
    expect(decide({ optedIn: false, mainRun: red, fix: null })).toMatchObject({ pass: false });
  });
});

describe('The latest fix pull request', () => {
  test('is the most recently merged pull request labeled run-ci', () => {
    const pulls = [
      pull(10, '2026-12-02T01:00:00Z', ['run-ci']),
      pull(11, '2026-12-02T03:00:00Z', ['other']),
      pull(12, null, ['run-ci']),
      pull(13, '2026-12-02T02:00:00Z', ['run-ci']),
    ];
    expect(latestFix(pulls)).toMatchObject({ number: 13 });
  });

  test('is null when no merged pull request has run-ci', () => {
    expect(latestFix([pull(1, '2026-12-02T01:00:00Z', []), pull(2, null, ['run-ci'])])).toBeNull();
  });
});
