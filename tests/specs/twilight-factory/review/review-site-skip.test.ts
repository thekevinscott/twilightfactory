/**
 * A Skip button beside Mark reviewed leaves the card unreviewed and puts it behind the others in the queue, without
 * touching the review file (#1506). The page itself is tested in review-site-browser (#1513).
 */
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

interface Review {
  hash: string;
  level: number;
  reviewed: boolean;
  pending?: boolean;
}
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

/**
 * Skips are kept in the page, not on disk, so nothing is stored. Skipped cards keep their order among themselves, and a
 * reviewed card has no Skip button.
 */
test('Skip puts an unreviewed card behind the other unreviewed ones and leaves the review file alone', async () => {
  const { order } = await loadDeck();
  const card = await loadCard();
  expect(order).toBeTypeOf('function');
  expect(card).toBeTypeOf('function');
  if (order === undefined || card === undefined) {
    return;
  }

  const reviews = [review('a', 0, true), review('b', 3), review('c', 1), review('e', 1)];
  expect(order(reviews, ['c']).map(r => r.hash)).toEqual(['e', 'b', 'c', 'a']);
  expect(order(reviews, ['c', 'e']).map(r => r.hash)).toEqual(['b', 'c', 'e', 'a']);
  expect(order(reviews, []).map(r => r.hash)).toEqual(['c', 'e', 'b', 'a']);

  const html = card(open);
  expect(html).toContain('data-mark="skipme"');
  expect(html).toMatch(/<button[^>]*data-skip="skipme"[^>]*>Skip<\/button>/);
  expect(card({ ...open, reviewed: true, reviewedBy: 'Kevin', reviewedOn: '2026-12-08' })).not.toContain('data-skip');
});
