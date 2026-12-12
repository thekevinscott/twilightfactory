/**
 * The test harness's screen assertion (#1778).
 */
import { expect, test } from 'vitest';
import { expectOnScreen } from '../../screen.ts';

/** A failed screen assertion on CI is all a fixer sees, so its message carries the screen text (#1778). */
test.skip('A failed screen assertion names the screen text in its message', () => {
  const text = 'tf  ⏵ main · tests passed\nClaude Code';
  expect(() => expectOnScreen(text, /tests running \(plain\)/g, 1)).toThrow('tf  ⏵ main · tests passed');
});
