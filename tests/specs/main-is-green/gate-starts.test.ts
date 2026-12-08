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

// A gate run that never starts leaves a failing check on every pull request (#1621).
describe('A gate that cannot start', () => {
  test('is watched on both events the gate listens to', () => {
    expect(Object.keys(parse(read('main-is-green.yml')).on).sort()).toEqual(['pull_request', 'pull_request_target']);
  });

  test('turns the tests run on main red', () => {
    const jobs: Record<string, Job> = parse(read('tests.yml')).jobs;
    const check = Object.values(jobs).find(job => scripts(job).includes('main-is-green.yml'));
    expect(check).toBeDefined();
    expect(scripts(check as Job)).toContain('startup_failure');
    expect(check?.['continue-on-error']).not.toBe(true);
  });
});
