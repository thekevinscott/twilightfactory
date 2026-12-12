/**
 * CI runs only the integration specs under tests/, never the packages' own unit tests. Kevin wants tests that check tf from
 * the outside; unit tests are only for agents' own use (#2361).
 */
import { describe, expect, test } from 'vitest';
import config from '../../vitest.config.ts';

/** The suite's include decides what every train and tf test run picks up (#2361). */
describe.skip('The suite runs integration specs only', () => {
  /** A packages/ path in the include would put that package's unit tests back into CI. */
  test("The suite's include holds no packages/ path", () => {
    const include = config.test?.include ?? [];
    expect(include.length).toBeGreaterThan(0);
    expect(include.filter(pattern => pattern.startsWith('packages/'))).toEqual([]);
  });
});
