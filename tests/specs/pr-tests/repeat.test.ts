import { describe, expect, test } from 'vitest';
import { select } from '../../../.github/scripts/pr-tests.mjs';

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

describe('Repeated specs', () => {
  test('an added spec runs repeatedly', () => {
    expect(pick(['A', 'tests/specs/twilight-factory/pr-pane/new.test.ts']).repeat).toEqual([
      'tests/specs/twilight-factory/pr-pane/new.test.ts',
    ]);
  });

  test('a modified spec runs repeatedly', () => {
    expect(pick(['M', 'tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts']).repeat).toEqual([
      'tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts',
    ]);
  });

  test('a modified package test runs repeatedly', () => {
    expect(pick(['M', 'packages/gh/tests/gh.test.ts']).repeat).toEqual(['packages/gh/tests/gh.test.ts']);
  });

  test('a changed spec still runs repeatedly when the full suite runs', () => {
    expect(pick(['M', 'tests/setup.ts'], ['A', 'tests/specs/gh/new.test.ts'])).toMatchObject({
      mode: 'full',
      repeat: ['tests/specs/gh/new.test.ts'],
    });
  });

  test.each([
    ['a deleted spec', 'D', 'tests/specs/gh/gh.test.ts'],
    ['a helper in a spec folder', 'M', 'tests/specs/twilight-factory/chat-context/session.mjs'],
    ['a source file', 'M', 'packages/twilight-factory/src/pr-pane.ts'],
    ['a fixture', 'M', 'tests/fixtures/pr-pane/x.json'],
  ])('%s runs nothing repeatedly', (_, status, path) => {
    expect(pick([status, path]).repeat).toEqual([]);
  });

  test('several changed specs are sorted', () => {
    expect(pick(['M', 'tests/specs/twilight-factory/pr-pane/pr-pane.test.ts'], ['A', 'tests/specs/gh/new.test.ts']).repeat).toEqual([
      'tests/specs/gh/new.test.ts',
      'tests/specs/twilight-factory/pr-pane/pr-pane.test.ts',
    ]);
  });
});
