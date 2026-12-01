import { describe, expect, test } from 'vitest';
import { decide, lastTestedRun } from '../../../.github/scripts/main-is-green.mjs';

const run = (id: number, conclusion: string) => ({ id, status: 'completed', conclusion, html_url: `https://example.com/run/${id}` });
const never = async () => false;

describe('Main runs that never finished testing', () => {
  test('the gate passes when the newest main run was cancelled by hand and the one before it passed', async () => {
    const mainRun = await lastTestedRun([run(2, 'cancelled'), run(1, 'success')], never);
    expect(mainRun).toMatchObject({ id: 1 });
    expect(decide({ optedIn: false, mainRun })).toMatchObject({ pass: true, dispatch: false });
  });

  test('the gate fails when a cancelled main run hides an older red one', async () => {
    const mainRun = await lastTestedRun([run(3, 'skipped'), run(2, 'cancelled'), run(1, 'failure')], never);
    expect(decide({ optedIn: false, mainRun })).toMatchObject({ pass: false, dispatch: false });
  });

  test('the gate fails when the newest main run hit its job timeout', async () => {
    const mainRun = await lastTestedRun([run(2, 'cancelled'), run(1, 'success')], async id => id === 2);
    expect(mainRun).toMatchObject({ id: 2, conclusion: 'timed_out' });
    const result = decide({ optedIn: false, mainRun });
    expect(result).toMatchObject({ pass: false, dispatch: false });
    expect(result.message).toContain('timed_out');
  });

  test('the gate passes when main has only untested runs', async () => {
    const mainRun = await lastTestedRun([run(1, 'cancelled')], never);
    expect(decide({ optedIn: false, mainRun })).toMatchObject({ pass: true, dispatch: false });
  });

  test('the gate passes when handed a cancelled main run directly', () => {
    expect(decide({ optedIn: false, mainRun: run(1, 'cancelled') })).toMatchObject({ pass: true, dispatch: false });
  });
});
