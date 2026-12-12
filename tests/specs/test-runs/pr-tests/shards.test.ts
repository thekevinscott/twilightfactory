/**
 * How pr-tests.yml splits the specs it picked into jobs, and runs each twice so a flake fails there and not on main (#388).
 */
import { describe, expect, test } from 'vitest';
import { shards } from '../../../../.github/scripts/pr-tests.mjs';

/** Pure units over `shards()`. */
describe.skip('Shards', () => {
  /** The full suite shards the same way tests.yml does, so its timings compare. */
  test('the full suite splits four ways, like tests.yml, and runs twice', () => {
    expect(shards({ mode: 'full', specs: [] })).toEqual([
      { name: 'full 1/4, pass 1/2', args: '--shard=1/4' },
      { name: 'full 2/4, pass 1/2', args: '--shard=2/4' },
      { name: 'full 3/4, pass 1/2', args: '--shard=3/4' },
      { name: 'full 4/4, pass 1/2', args: '--shard=4/4' },
      { name: 'full 1/4, pass 2/2', args: '--shard=1/4' },
      { name: 'full 2/4, pass 2/2', args: '--shard=2/4' },
      { name: 'full 3/4, pass 2/2', args: '--shard=3/4' },
      { name: 'full 4/4, pass 2/2', args: '--shard=4/4' },
    ]);
  });

  /** A subset is small enough for one job. */
  test('a subset runs in one job, twice', () => {
    expect(shards({ mode: 'subset', specs: ['tests/specs/gh/', 'tests/specs/pr-tests/'] })).toEqual([
      { name: 'subset, pass 1/2', args: 'tests/specs/gh/ tests/specs/pr-tests/' },
      { name: 'subset, pass 2/2', args: 'tests/specs/gh/ tests/specs/pr-tests/' },
    ]);
  });

  /** A diff with no specs still gets one job, so the check reports instead of staying empty. */
  test('no specs still lints in one job', () => {
    expect(shards({ mode: 'none', specs: [] })).toEqual([{ name: 'lint only', args: '' }]);
  });
});
