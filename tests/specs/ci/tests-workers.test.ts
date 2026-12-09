/**
 * How tests.yml runs the suite on its runner (#274). Since #2357 it runs in one job, not eight shards.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
const job = workflow.jobs.tests;
const command: string = job.steps.find((step: { run?: string }) => step.run?.includes('tests/docker/run.sh')).run;

/** Eight shards took about 10 of the account's 20 concurrent runner jobs per run, so only two runs fit at once (#2357). One job of three vitest workers, vitest's own default on a 4-vCPU runner, leaves one vCPU for vitest itself, docker and the progress poster. */
test('tests.yml runs the suite in one job of three vitest workers', () => {
  expect(job.strategy).toBeUndefined();
  expect(command).not.toContain('--shard');
  expect(command).toContain('--maxWorkers=3');
  expect(job.name).toBe('tests');
});

/** The budget specs stay on a runner of their own, so the suite's load doesn't move their numbers (#268). */
test('The budget job still runs on its own runner', () => {
  expect(workflow.jobs.budget.env.SUITE).toBe('budget');
  expect(workflow.jobs.budget.needs).toBeUndefined();
});
