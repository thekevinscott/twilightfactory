import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

interface Job {
  if?: string;
  'continue-on-error'?: boolean;
  needs?: string | string[];
  steps: { run?: string }[];
}
interface Workflow {
  on: Record<string, { inputs?: Record<string, unknown> } | null>;
  jobs: Record<string, Job>;
}

const workflow = (name: string): Workflow => parse(readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8'));
const scripts = (job: Job) => job.steps.map(step => step.run ?? '').join('\n');

// The gate dispatches tests.yml with GITHUB_TOKEN, and GitHub starts no workflow_run for events that token caused.
describe('A run-ci pull request whose tests run the gate dispatched', () => {
  test('the tests run asks for the recheck itself once its tests finish, on branches only', () => {
    const { jobs } = workflow('tests.yml');
    const recheck = Object.values(jobs).find(job => scripts(job).includes('gh workflow run recheck-run-ci.yml'));
    expect(recheck).toBeDefined();
    expect([recheck?.needs].flat()).toContain('tests');
    expect(recheck?.if).toContain('always()');
    expect(recheck?.if).toContain("github.ref != 'refs/heads/main'");
    expect(scripts(recheck as Job)).toContain('github.run_id');
  });

  test('a failed recheck dispatch cannot turn the tests run red', () => {
    const { jobs } = workflow('tests.yml');
    const recheck = Object.values(jobs).find(job => scripts(job).includes('gh workflow run recheck-run-ci.yml'));
    expect(recheck?.['continue-on-error']).toBe(true);
  });

  test('the recheck starts from a dispatch, not from workflow_run', () => {
    const { on } = workflow('recheck-run-ci.yml');
    expect(Object.keys(on)).toEqual(['workflow_dispatch']);
    expect(on.workflow_dispatch?.inputs).toHaveProperty('run_id');
  });
});
