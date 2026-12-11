import { expect, test } from 'vitest';
import { multiply } from '../src/math.ts';

test('multiplies two numbers', () => {
  expect(multiply(2, 3)).toBe(6);
});

test('multiplies by zero', () => {
  expect(multiply(2, 0)).toBe(0);
});
