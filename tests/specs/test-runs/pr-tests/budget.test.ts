/**
 * How pr-tests.yml runs the timing budgets in tests/budget, which run only with SUITE=budget (#268).
 */
import { describe, expect, test } from 'vitest';
import { select, shards } from '../../../../.github/scripts/pr-tests.mjs';

const specs = ['tests/specs/gh/gh.test.ts', 'tests/specs/twilight-factory/basic.test.ts'];

const pick = (...paths: string[]) =>
  select(
    paths.map(path => ({ status: 'M', path })),
    specs,
  );

/** The budgets run only with SUITE=budget, alone on a runner, so other specs' load doesn't move their numbers (#268). */
describe.skip('Timing budgets', () => {
  /** A budget change needs only the budgets to check it. */
  test('a changed budget runs the budgets and nothing else', () => {
    expect(pick('tests/budget/startup.test.ts')).toMatchObject({ mode: 'subset', specs: [], budget: true, repeat: [] });
  });

  /** A change that runs everything could move any timing, so the budgets run too. */
  test('the full suite also runs the budgets', () => {
    expect(pick('tests/setup.ts')).toMatchObject({ mode: 'full', budget: true });
  });

  /** A subset of specs can't move a timing budget, so the budgets stay off. */
  test('a subset of specs runs no budgets', () => {
    expect(pick('tests/specs/gh/gh.test.ts')).toMatchObject({ mode: 'subset', budget: false });
  });

  /** Two passes, so a timing that only passes once shows up as a flake. */
  test('the budgets run in their own job, twice', () => {
    expect(shards({ mode: 'subset', specs: [], budget: true })).toEqual([
      { name: 'budget, pass 1/2', args: '', suite: 'budget' },
      { name: 'budget, pass 2/2', args: '', suite: 'budget' },
    ]);
  });

  /** The budgets never share a runner with the subset, so its load can't skew their timings. */
  test('the budgets join a subset in a job of their own', () => {
    expect(shards({ mode: 'subset', specs: ['tests/specs/gh/'], budget: true }).map(({ name }: { name: string }) => name)).toEqual([
      'subset, pass 1/2',
      'budget, pass 1/2',
      'subset, pass 2/2',
      'budget, pass 2/2',
    ]);
  });
});
