/**
 * CI keeps no spec durations and shards no specs by them (#2456). Under trains nothing runs on main (#1924), so a job that
 * saves durations only on main never runs, and with one test job there are no shards to split.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

const path = (file: string) => new URL(`../../../${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

/** Kevin wants one test job in CI and nothing else (#2453, #2454, #2456). */
describe.skip('CI keeps no spec durations', () => {
  /** No step in any job of tests.yml saves, restores or writes the durations cache. */
  test('tests.yml neither saves nor restores spec durations', () => {
    const { jobs } = parse(read('.github/workflows/tests.yml'));
    expect(Object.keys(jobs)).not.toContain('durations');
    const steps = Object.values(jobs as Record<string, { steps: { run?: string; with?: { path?: string } }[] }>).flatMap(job => job.steps);
    expect(steps.filter(step => step.run?.includes('test-durations') || step.with?.path?.includes('test-durations'))).toEqual([]);
  });

  /** Kevin never asked for the median report, so CI no longer runs it (#2454). It moved here with the duration spec's removal. */
  test('CI runs no median job', () => {
    const { jobs } = parse(read('.github/workflows/tests.yml'));
    expect(Object.keys(jobs)).not.toContain('median');
  });

  /** Vitest splits specs its own way, so the duration sequencer and its script are gone. */
  test('Vitest uses its default sequencer, and the durations script is gone', () => {
    expect(read('tests/vitest.config.ts')).not.toMatch(/DurationSequencer/);
    expect(existsSync(path('tests/duration-sequencer.ts'))).toBe(false);
    expect(existsSync(path('.github/scripts/test-durations.mjs'))).toBe(false);
  });
});
