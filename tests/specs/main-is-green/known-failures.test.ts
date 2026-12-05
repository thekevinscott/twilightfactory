import { describe, expect, test } from 'vitest';
import { decide, newFailures, runFailures } from '../../../.github/scripts/main-is-green.mjs';

const run = (status: string, conclusion: string | null = null) => ({ status, conclusion, html_url: 'https://example.com/run' });
const red = run('completed', 'failure');
const job = (name: string, conclusion: string) => ({ name, conclusion });
const report = (file: string, failed: string[], message = '') => ({
  testResults: [
    {
      name: `/work/tests/specs/${file}`,
      status: 'failed',
      message,
      assertionResults: [...failed.map(fullName => ({ fullName, status: 'failed' })), { fullName: 'passes', status: 'passed' }],
    },
  ],
});

// Main's last run: shard 2 fails one mod spec, typecheck fails.
const mainFailures = runFailures(
  [job('tests (1/8)', 'success'), job('tests (2/8)', 'failure'), job('typecheck', 'failure'), job('median', 'failure')],
  { 2: report('claude-code/status.test.ts', ['It draws the status row']) },
);

describe('A run-ci pull request whose own run fails only what main fails (#1048)', () => {
  test('the gate passes when its failures are a subset of main last run failures', () => {
    const own = runFailures([job('tests (5/8)', 'failure'), job('typecheck', 'failure')], {
      5: report('claude-code/status.test.ts', ['It draws the status row']),
    });
    const result = decide({ optedIn: true, ownRun: red, mainRun: red, newFailures: newFailures(own, mainFailures) });
    expect(result).toMatchObject({ pass: true, dispatch: false });
    expect(result.message).toContain('main');
  });

  test('a spec file that fails to load counts by its file, the same in both runs', () => {
    const load = report('claude-code/hooks.test.ts', [], 'hooks module did not load');
    const main = runFailures([job('tests (3/8)', 'failure')], { 3: load });
    const own = runFailures([job('tests (6/8)', 'failure')], { 6: load });
    expect(newFailures(own, main)).toEqual([]);
  });

  test('the gate fails when its run fails a test main passes', () => {
    const own = runFailures([job('tests (5/8)', 'failure')], {
      5: report('claude-code/status.test.ts', ['It draws the status row', 'It draws the footer']),
    });
    const beyond = newFailures(own, mainFailures);
    expect(beyond).toEqual(['/work/tests/specs/claude-code/status.test.ts > It draws the footer']);
    const result = decide({ optedIn: true, ownRun: red, mainRun: red, newFailures: beyond });
    expect(result).toMatchObject({ pass: false, dispatch: false });
    expect(result.message).toContain('It draws the footer');
  });

  test('the gate fails when its run fails a job main passes', () => {
    const own = runFailures([job('budget', 'failure')], {});
    expect(newFailures(own, mainFailures)).toEqual(['budget']);
  });

  test('a failed job that is not a gate does not count', () => {
    const own = runFailures([job('median', 'failure'), job('recheck-run-ci', 'failure')], {});
    expect(newFailures(own, runFailures([], {}))).toEqual([]);
  });

  test('the gate fails when a failed shard left no report to compare', () => {
    const own = runFailures([job('tests (5/8)', 'failure')], {});
    expect(own).toBeNull();
    expect(runFailures([job('tests (5/8)', 'failure')], { 5: { testResults: [] } })).toBeNull();
    expect(newFailures(own, mainFailures)).toBeNull();
    expect(decide({ optedIn: true, ownRun: red, mainRun: red, newFailures: null })).toMatchObject({ pass: false });
  });

  test('the gate fails when main is green, whatever the comparison says', () => {
    expect(decide({ optedIn: true, ownRun: red, mainRun: run('completed', 'success'), newFailures: [] })).toMatchObject({ pass: false });
  });
});
