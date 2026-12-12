/**
 * CI runs no typecheck; it stays local, where agents run it before they commit (#1830).
 */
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

/** Every shard uses the shared setup, so a typecheck there would run eight times per run (#1830). */
test.skip('The shared test setup does not typecheck', () => {
  expect(typechecks(parse(read('.github/actions/setup-tests/action.yml')).runs.steps)).toBe(false);
});

for (const workflow of ['tests.yml', 'pr-tests.yml']) {
  /** Neither workflow has a typecheck job or a step that runs one, and no job waits on one. */
  test.skip(`${workflow} does not typecheck`, () => {
    const jobs: Record<string, Job & { needs?: string | string[] }> = parse(read(`.github/workflows/${workflow}`)).jobs;
    expect(Object.keys(jobs)).not.toContain('typecheck');
    expect(
      Object.entries(jobs)
        .filter(([, job]) => typechecks(job.steps))
        .map(([name]) => name),
    ).toEqual([]);
    expect(Object.values(jobs).flatMap(job => [job.needs ?? []].flat())).not.toContain('typecheck');
  });
}
