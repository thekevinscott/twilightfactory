/** The pane's label for `main` when it fails (#1576). */
import { expect, test } from 'vitest';
import { mainLabel } from '../../../../packages/twilight-factory/src/main-label.ts';

/** Main failed and no failing-main issue is open, so nothing is fixing it. The label says only failing, not fixing (#1576). */
test('Main failing with no failing-main issue open does not read as fixing', () => {
  const { label } = mainLabel({ state: 'STOP', failing: true, fixing: [] });
  expect(label).not.toMatch(/fixing/);
  expect(label).toBe('failing');
});
