/**
 * How tests.yml runs the suite on its runner (#274). Since #2357 it runs in one job, not eight shards, and since #2453 that job runs the budget specs too.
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

/** A train runs one test job, budget specs included (#2453). They run in a step after the suite's, so the suite's load still doesn't move their numbers (#268). */
test('The budget specs run in the one tests job, after the suite', () => {
  expect(Object.keys(workflow.jobs)).toEqual(['tests']);
  const runs = job.steps.filter((step: { run?: string }) => step.run?.includes('tests/docker/run.sh'));
  expect(runs).toHaveLength(2);
  expect(runs[0].env?.SUITE).toBeUndefined();
  expect(runs[1].env?.SUITE).toBe('budget');
});
