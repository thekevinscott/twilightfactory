import { expect } from 'vitest';

export const expectOnScreen = (text: string, pattern: RegExp, count: number) =>
  // biome-ignore lint/suspicious/noMisplacedAssertion: called only from inside tests.
  expect(text.match(pattern), `${pattern} on the screen:\n${text}\n`).toHaveLength(count);
