import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// #1473 (Kevin's comment): one review card at a time, unreviewed first then by level,
// with left and right buttons and arrow keys to step, and the position shown as `3 / 245`.

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, site), 'utf8');

interface Review { hash: string; level: number; reviewed: boolean }
interface Deck {
  order?: (reviews: Review[]) => Review[];
  step?: (index: number, delta: number, length: number) => number;
  position?: (index: number, length: number) => string;
}
const loadDeck = async () => (await import(new URL('deck.js', site).href).catch(() => ({}))) as Deck;

const review = (hash: string, level: number, reviewed = false): Review => ({ hash, level, reviewed });

test('The review site shows one card at a time, in order, stepped by buttons and arrow keys', async () => {
  const { order, step, position } = await loadDeck();
  expect(order).toBeTypeOf('function');
  expect(step).toBeTypeOf('function');
  expect(position).toBeTypeOf('function');
  if (order === undefined || step === undefined || position === undefined) { return; }

  const sorted = order([review('a', 0, true), review('b', 3), review('c', 1), review('d', 2, true), review('e', 1)]);
  expect(sorted.map(r => r.hash)).toEqual(['c', 'e', 'b', 'a', 'd']);

  expect(step(0, 1, 245)).toBe(1);
  expect(step(5, -1, 245)).toBe(4);
  expect(step(0, -1, 245)).toBe(0);
  expect(step(244, 1, 245)).toBe(244);
  expect(position(2, 245)).toBe('3 / 245');

  const html = read('index.html');
  expect(html).toMatch(/import \{[^}]*\border\b[^}]*\} from "\.\/deck\.js"/);
  expect(html).toMatch(/<button[^>]*data-step="-1"/);
  expect(html).toMatch(/<button[^>]*data-step="1"/);
  expect(html).toContain("'ArrowLeft'");
  expect(html).toContain("'ArrowRight'");
});
