import { expect, test } from 'vitest';
import { expectOnScreen } from '../../screen.ts';

// A failed screen assertion on CI is all a fixer sees, so it carries the screen (#1778).
test('A failed screen assertion names the screen text in its message', () => {
  const text = 'tf  ⏵ main · tests passed\nClaude Code';
  expect(() => expectOnScreen(text, /tests running \(plain\)/g, 1)).toThrow('tf  ⏵ main · tests passed');
});
