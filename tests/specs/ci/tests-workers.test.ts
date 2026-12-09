/**
 * How tests.yml splits the suite across runners (#274).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
const job = workflow.jobs.tests;
const command: string = job.steps.find((step: { run?: string }) => step.run?.includes('tests/docker/run.sh')).run;

/** On a 4-vCPU runner, three tf launches at once double each spec's time. Two workers on twice the shards cut the median launching spec by about a quarter for the same wall time (#274, runs 46705795708 and 46705813664). */
test('tests.yml runs the suite in eight shards of two vitest workers each', () => {
  expect(job.strategy.matrix.shard).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(command).toMatch(/--shard=\$\{\{ matrix\.shard \}\}\/8\b/);
  expect(command).toContain('--maxWorkers=2');
});
