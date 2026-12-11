import { expect, test } from 'vitest';
import { add } from '../src/math.ts';

test('adds two numbers', () => {
  expect(add(2, 3)).toBe(5);
});

test('adds a negative number', () => {
  expect(add(2, -3)).toBe(-1);
});
