import { expect, test } from 'vitest';
import { mainLabel } from '../../../../packages/twilight-factory/src/main-label.ts';

// #1576: main failed and no failing-main issue is open yet, so nothing is fixing it.
test('Main failing with no failing-main issue open does not read as fixing', () => {
  const { label } = mainLabel({ state: 'STOP', failing: true, fixing: [] });
  expect(label).not.toMatch(/fixing/);
  expect(label).toBe('failing');
});
