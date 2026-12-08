import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

interface Job {
  if?: string;
  'continue-on-error'?: boolean;
  steps: { run?: string }[];
}

const read = (name: string) => readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8');
const scripts = (job: Job) => job.steps.map(step => step.run ?? '').join('\n');

// Every pull_request_target run of the gate ended in startup_failure, and each one left a failing check (#1621).
describe('A gate that cannot start', () => {
  test('the gate listens only to pull_request, the event it starts on', () => {
    expect(Object.keys(parse(read('main-is-green.yml')).on)).toEqual(['pull_request']);
  });

  test('turns the tests run on main red', () => {
    const jobs: Record<string, Job> = parse(read('tests.yml')).jobs;
    const check = Object.values(jobs).find(job => scripts(job).includes('main-is-green.yml'));
    expect(check).toBeDefined();
    expect(scripts(check as Job)).toContain('startup_failure');
    expect(check?.['continue-on-error']).not.toBe(true);
  });
});
