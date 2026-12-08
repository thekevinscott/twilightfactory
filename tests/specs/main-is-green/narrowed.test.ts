import { describe, expect, test } from 'vitest';
import { decide, testHarnessChanges } from '../../../.github/scripts/main-is-green.mjs';

const run = (status: string, conclusion: string | null = null) => ({ status, conclusion, html_url: 'https://example.com/run' });

describe('A run-ci pull request cannot narrow the run it is judged by', () => {
  test('the gate fails a run-ci pull request that changes tests.yml, even when its own run passed', () => {
    const result = decide({
      optedIn: true,
      ownRun: run('completed', 'success'),
      mainRun: run('completed', 'failure'),
      harnessChanges: ['.github/workflows/tests.yml'],
    });
    expect(result).toMatchObject({ pass: false, dispatch: false });
    expect(result.message).toContain('.github/workflows/tests.yml');
  });

  test.each([
    '.github/workflows/tests.yml',
    '.github/actions/setup-tests/action.yml',
    'tests/docker/run.sh',
    'tests/vitest.config.ts',
  ])('%s counts as a change to the test run', path => {
    expect(testHarnessChanges([path])).toEqual([path]);
  });

  test('a change to code and specs does not count as one', () => {
    expect(testHarnessChanges(['packages/gh/src/index.ts', 'tests/specs/main-is-green/decide.test.ts'])).toEqual([]);
  });

  test('the gate still passes a run-ci pull request whose own run passed and that leaves the test run alone', () => {
    expect(
      decide({ optedIn: true, ownRun: run('completed', 'success'), mainRun: run('completed', 'failure'), harnessChanges: [] }),
    ).toMatchObject({ pass: true });
  });
});
