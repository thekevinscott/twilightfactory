/**
 * The review site's deck logic: one card at a time, unreviewed first then by level, stepped left and right (#1473),
 * with no position counter such as `1 / 295` (#1501). The page itself is tested in review-site-browser (#1513).
 */
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

interface Review {
  hash: string;
  level: number;
  reviewed: boolean;
  source?: string;
}
interface Deck {
  order?: (reviews: Review[]) => Review[];
  step?: (index: number, delta: number, length: number) => number;
  position?: (index: number, length: number) => string;
}
const loadDeck = async () => (await import(new URL('deck.js', site).href).catch(() => ({}))) as Deck;

const review = (hash: string, level: number, reviewed = false): Review => ({ hash, level, reviewed });

/**
 * Stepping clamps at the first and last card instead of wrapping, and the deck exports no position helper, so no
 * counter can creep back in.
 */
test.skip('The review site shows one card at a time, in order, stepped by buttons and arrow keys', async () => {
  const { order, step, position } = await loadDeck();
  expect(order).toBeTypeOf('function');
  expect(step).toBeTypeOf('function');
  expect(position).toBeUndefined();
  if (order === undefined || step === undefined) {
    return;
  }

  const sorted = order([review('a', 0, true), review('b', 3), review('c', 1), review('d', 2, true), review('e', 1)]);
  expect(sorted.map(r => r.hash)).toEqual(['c', 'e', 'b', 'a', 'd']);

  expect(step(0, 1, 245)).toBe(1);
  expect(step(5, -1, 245)).toBe(4);
  expect(step(0, -1, 245)).toBe(0);
  expect(step(244, 1, 245)).toBe(244);
});

/**
 * Flags from one pull request sit together, so Kevin reads one change at a time instead of switching between
 * unrelated ones (#2590). Before this, flags at one level were sorted by their random names and scattered.
 */
test.skip('The review site keeps one pull request’s flags together', async () => {
  const { order, step } = await loadDeck();
  expect(order).toBeTypeOf('function');
  expect(step).toBeTypeOf('function');
  if (order === undefined || step === undefined) {
    return;
  }

  const flag = (hash: string, source: string, created: string) => ({ ...review(hash, 2), source, created });
  const sorted = order([
    flag('a1', 'pr #10', '2026-12-01T10:00:00Z'),
    flag('b1', 'pr #20', '2026-12-01T12:00:00Z'),
    flag('c1', 'pr #10', '2026-12-01T11:00:00Z'),
    flag('d1', 'pr #10', '2026-12-01T09:00:00Z'),
  ]);

  const visited: string[] = [];
  let index = 0;
  for (const _ of sorted) {
    visited.push(sorted[index]?.source as string);
    index = step(index, 1, sorted.length);
  }
  const first = visited.indexOf('pr #10');
  expect(visited.slice(first, first + 3)).toEqual(['pr #10', 'pr #10', 'pr #10']);
});
