import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// #1506: a Skip button beside Mark reviewed leaves the card unreviewed and puts it
// back in the queue behind the others; it never touches the review file.

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, site), 'utf8');

interface Review { hash: string; level: number; reviewed: boolean; pending?: boolean }
interface Deck {
  order?: (reviews: Review[], skipped?: string[]) => Review[];
}
type Card = (review: Record<string, unknown>) => string;
const loadDeck = async () => (await import(new URL('deck.js', site).href).catch(() => ({}))) as Deck;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const review = (hash: string, level: number, reviewed = false): Review => ({ hash, level, reviewed });

const open = {
  hash: 'skipme',
  level: 2,
  html: '<p>x</p>',
  images: [],
  reviewed: false,
  pending: false,
};

test('Skip puts an unreviewed card behind the other unreviewed ones and leaves the review file alone', async () => {
  const { order } = await loadDeck();
  const card = await loadCard();
  expect(order).toBeTypeOf('function');
  expect(card).toBeTypeOf('function');
  if (order === undefined || card === undefined) { return; }

  const reviews = [review('a', 0, true), review('b', 3), review('c', 1), review('e', 1)];
  expect(order(reviews, ['c']).map(r => r.hash)).toEqual(['e', 'b', 'c', 'a']);
  expect(order(reviews, ['c', 'e']).map(r => r.hash)).toEqual(['b', 'c', 'e', 'a']);
  expect(order(reviews, []).map(r => r.hash)).toEqual(['c', 'e', 'b', 'a']);

  const html = card(open);
  expect(html).toContain('data-mark="skipme"');
  expect(html).toMatch(/<button[^>]*data-skip="skipme"[^>]*>Skip<\/button>/);
  expect(card({ ...open, reviewed: true, reviewedBy: 'Kevin', reviewedOn: '2026-12-08' })).not.toContain('data-skip');

  const page = read('index.html');
  expect(page).toContain("closest('[data-skip]')");
  const skipHandler = page.slice(page.indexOf("closest('[data-skip]')"));
  expect(skipHandler.slice(0, skipHandler.indexOf('});'))).not.toContain('fetch(');
});
