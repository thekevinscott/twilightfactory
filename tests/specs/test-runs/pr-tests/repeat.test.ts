/**
 * pr-tests.yml runs each added or changed spec file extra times, so a timing flake fails on the pull request instead of on main (#358).
 */
import { describe, expect, test } from 'vitest';
import { select } from '../../../../.github/scripts/pr-tests.mjs';

const specs = [
  'tests/specs/gh/gh.test.ts',
  'tests/specs/twilight-factory/pr-pane/pr-pane.test.ts',
  'tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts',
  'tests/specs/twilight-factory/chat-context/chat-context.test.ts',
];

const pick = (...changes: [string, string][]) =>
  select(
    changes.map(([status, path]) => ({ status, path })),
    specs,
  );

/** Pure units over `select()`, which reads the diff's file statuses. */
describe.skip('Repeated specs', () => {
  /** A new spec is where a flake is most likely, so it repeats. */
  test('an added spec runs repeatedly', () => {
    expect(pick(['A', 'tests/specs/twilight-factory/pr-pane/new.test.ts']).repeat).toEqual(['tests/specs/twilight-factory/pr-pane/new.test.ts']);
  });

  /** An edit to a spec can make it flaky as well. */
  test('a modified spec runs repeatedly', () => {
    expect(pick(['M', 'tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts']).repeat).toEqual([
      'tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts',
    ]);
  });

  /** A package's unit tests are not in the suite, so they never run in CI, repeated or not (#2361). */
  test('a modified package test does not run repeatedly', () => {
    expect(pick(['M', 'packages/gh/tests/gh.test.ts']).repeat).toEqual([]);
  });

  /** Repeats come on top of the full suite, not instead of it. */
  test('a changed spec still runs repeatedly when the full suite runs', () => {
    expect(pick(['M', 'tests/setup.ts'], ['A', 'tests/specs/gh/new.test.ts'])).toMatchObject({
      mode: 'full',
      repeat: ['tests/specs/gh/new.test.ts'],
    });
  });

  /** Only spec files repeat. Helpers, sources and fixtures run as part of their specs, and a deleted spec has nothing left to run. */
  test.each([
    ['a deleted spec', 'D', 'tests/specs/gh/gh.test.ts'],
    ['a helper in a spec folder', 'M', 'tests/specs/twilight-factory/chat-context/session.mjs'],
    ['a source file', 'M', 'packages/twilight-factory/src/pr-pane.ts'],
    ['a fixture', 'M', 'tests/fixtures/pr-pane/x.json'],
  ])('%s runs nothing repeatedly', (_, status, path) => {
    expect(pick([status, path]).repeat).toEqual([]);
  });

  /** Sorted, so the job list is stable from run to run. */
  test('several changed specs are sorted', () => {
    expect(pick(['M', 'tests/specs/twilight-factory/pr-pane/pr-pane.test.ts'], ['A', 'tests/specs/gh/new.test.ts']).repeat).toEqual([
      'tests/specs/gh/new.test.ts',
      'tests/specs/twilight-factory/pr-pane/pr-pane.test.ts',
    ]);
  });
});
