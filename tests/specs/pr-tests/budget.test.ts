import { describe, expect, test } from 'vitest';
import { select, shards } from '../../../.github/scripts/pr-tests.mjs';

const specs = ['tests/specs/gh/gh.test.ts', 'tests/specs/twilight-factory/basic.test.ts'];

const pick = (...paths: string[]) =>
  select(
    paths.map(path => ({ status: 'M', path })),
    specs,
  );

// tests/budget holds the timing budgets, which only run with SUITE=budget, alone on a runner (#268).
describe('Timing budgets', () => {
  test('a changed budget runs the budgets and nothing else', () => {
    expect(pick('tests/budget/startup.test.ts')).toMatchObject({ mode: 'subset', specs: [], budget: true, repeat: [] });
  });

  test('the full suite also runs the budgets', () => {
    expect(pick('tests/setup.ts')).toMatchObject({ mode: 'full', budget: true });
  });

  test('a subset of specs runs no budgets', () => {
    expect(pick('tests/specs/gh/gh.test.ts')).toMatchObject({ mode: 'subset', budget: false });
  });

  test('the budgets run in their own job, twice', () => {
    expect(shards({ mode: 'subset', specs: [], budget: true })).toEqual([
      { name: 'budget, pass 1/2', args: '', suite: 'budget' },
      { name: 'budget, pass 2/2', args: '', suite: 'budget' },
    ]);
  });

  test('the budgets join a subset in a job of their own', () => {
    expect(shards({ mode: 'subset', specs: ['tests/specs/gh/'], budget: true }).map(({ name }: { name: string }) => name)).toEqual([
      'subset, pass 1/2',
      'budget, pass 1/2',
      'subset, pass 2/2',
      'budget, pass 2/2',
    ]);
  });
});
