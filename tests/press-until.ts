import { vi } from 'vitest';
import type { startClaude } from './claude-code.ts';

type Term = ReturnType<typeof startClaude>;

const until = (check: () => boolean, timeout?: number) =>
  vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('not yet');
      }
    },
    { timeout },
  );

// The focus ring draws in reverse video. Read by cell, since an emoji is two cells wide.
const ringText = (term: Term) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen's size.
  Array.from({ length: term._rows }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: term._cols }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  )
    .filter(text => text.trim())
    .join('|');

// Presses the key until the check holds, one press at a time, each waiting for the ring to move: a fixed pause let a
// slow render take a second key past the target on a loaded runner (#2299, #2306). `timeout` is the final wait's.
export const pressUntil = async (term: Term, key: string, check: () => boolean, { timeout }: { timeout?: number } = {}) => {
  for (let step = 0; step < 4 && !check(); step += 1) {
    const before = ringText(term);
    term.write(key);
    await until(() => ![before, ''].includes(ringText(term)), 15_000);
  }
  await until(check, timeout);
};
