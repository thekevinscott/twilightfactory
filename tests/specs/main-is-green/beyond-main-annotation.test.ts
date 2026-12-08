import { expect, test } from 'vitest';
import { BEYOND_MAIN_TITLE, beyondMainAnnotation } from '../../../.github/scripts/main-is-green.mjs';

// #1664: the gate writes every failure main doesn't have as one annotation, so tf can hand the full list to the fix PR's agent.

test('The gate annotates every failure beyond main, one per line', () => {
  const failures = ['/work/tests/specs/state/json.test.ts > It reads 100%', '/work/tests/specs/tests-due-failed.test.ts > It waits'];
  expect(beyondMainAnnotation(failures)).toBe(
    `::error title=${BEYOND_MAIN_TITLE}::/work/tests/specs/state/json.test.ts > It reads 100%25%0A/work/tests/specs/tests-due-failed.test.ts > It waits`,
  );
});

test('The gate writes no annotation when nothing fails beyond main', () => {
  expect(beyondMainAnnotation([])).toBeNull();
  expect(beyondMainAnnotation(null)).toBeNull();
});
