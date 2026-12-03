import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

interface Step {
  uses?: string;
  run?: string;
}
interface Job {
  steps: Step[];
}

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
const typechecks = (steps: Step[]) => steps.some(step => /\bjust typecheck\b/.test(step.run ?? ''));

// Typecheck in the shared setup ran in all 8 shards, the budget job and every pr-tests job (#859).
test('The shared test setup does not typecheck', () => {
  expect(typechecks(parse(read('.github/actions/setup-tests/action.yml')).runs.steps)).toBe(false);
});

for (const workflow of ['tests.yml', 'pr-tests.yml']) {
  test(`${workflow} typechecks in one job of its own`, () => {
    const jobs: Record<string, Job> = parse(read(`.github/workflows/${workflow}`)).jobs;
    const checking = Object.entries(jobs).filter(([, job]) => typechecks(job.steps));
    expect(checking.map(([name]) => name)).toEqual(['typecheck']);
    expect(jobs.typecheck.steps.some(step => step.run?.includes('tests/docker/run.sh'))).toBe(false);
  });
}
