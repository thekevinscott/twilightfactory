/**
 * How tests.yml runs the suite on its runner (#274). Since #2357 it runs in one job, not eight shards.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
const job = workflow.jobs.tests;
const command: string = job.steps.find((step: { run?: string }) => step.run?.includes('tests/docker/run.sh')).run;

/** Eight shards took about 10 of the account's 20 concurrent runner jobs per run, so only two runs fit at once (#2357). The one job keeps the shards' two vitest workers: with three, a timing spec ran a quarter slower and missed its budget on a train (#274, #2357). */
test('tests.yml runs the suite in one job of two vitest workers', () => {
  expect(job.strategy).toBeUndefined();
  expect(command).not.toContain('--shard');
  expect(command).toContain('--maxWorkers=2');
  expect(job.name).toBe('tests');
});

/** A run takes one runner job (#2359). The budget specs run after the suite in that job, so the suite's load doesn't move their numbers (#268). */
test('tests.yml runs the budget after the suite, in the same job', () => {
  expect(Object.keys(workflow.jobs)).toEqual(['tests']);
  const steps: { run?: string; env?: { SUITE?: string } }[] = job.steps;
  const budget = steps.findIndex(step => step.env?.SUITE === 'budget' && step.run?.includes('tests/docker/run.sh'));
  expect(budget).toBeGreaterThan(steps.findIndex(step => step.run === command));
});
