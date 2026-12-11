/**
 * Every train runs the spec-prose check, the one that fails on a spec file, `describe` or `test` without a doc comment
 * (#1969). It lives with the docs package, outside the suite's include, so it ran nowhere once CI ran only integration
 * specs (#2361). Kevin brought it back to trains in a step of its own (#2476).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

interface Step {
  name?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
}
interface Workflow {
  jobs: Record<string, { steps?: Step[] }>;
}

const root = fileURLToPath(new URL('../../../', import.meta.url));
const workflow = (file: string): Workflow => {
  const full = `${root}.github/workflows/${file}`;
  return existsSync(full) ? parse(readFileSync(full, 'utf8')) : { jobs: {} };
};
const proseSteps = (file: string) =>
  Object.values(workflow(file).jobs)
    .flatMap(job => job.steps ?? [])
    .filter(step => step.env?.SUITE === 'prose' && step.run?.includes('tests/docker/run.sh'));

/** The train's run and main's run each carry a step for spec-prose, and the suite's own step stays integration specs only (#2476). */
describe('Spec-prose runs in its own CI step', () => {
  /** A train must fail on a spec without its prose, so the rule in AGENTS.md holds on main (#2476). */
  test('The train job runs spec-prose in a step of its own, even after a failed suite', () => {
    const steps = proseSteps('train-tests.yml');
    expect(steps).toHaveLength(1);
    expect(steps[0]?.if).toContain('!cancelled()');
  });

  /** Main's run tests what a train tests, spec-prose included (#2476). */
  test("Main's tests run carries the same spec-prose step", () => {
    expect(proseSteps('tests.yml').map(step => step.run)).toEqual(proseSteps('train-tests.yml').map(step => step.run));
  });

  /** That step picks up spec-prose and nothing else, so no package's unit tests come back into CI with it (#2361). */
  test('The prose suite holds only the spec-prose check', () => {
    const files = execFileSync('node_modules/.bin/vitest', ['list', '--filesOnly', '--config', 'tests/vitest.config.ts', '--root', '.'], {
      cwd: root,
      env: { ...process.env, SUITE: 'prose' },
      encoding: 'utf8',
    })
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
    expect(files).toEqual(['packages/docs/tests/spec-prose.test.ts']);
  });
});
