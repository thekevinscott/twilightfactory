/**
 * A review card has no Skip button (#1946). The deck's arrows already move between cards, so Skip, which came in with
 * #1506, did nothing they don't.
 */
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

type Card = (review: Record<string, unknown>) => string;
const loadDeck = async () => (await import(new URL('deck.js', site).href).catch(() => ({}))) as Record<string, unknown>;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const open = {
  hash: 'open',
  level: 2,
  html: '<p>x</p>',
  images: [],
  reviewed: false,
  pending: false,
};

/** Mark reviewed stays, and neither the card nor the deck offers Skip. */
test.skip('A review card has Mark reviewed and no Skip button', async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }

  const html = card(open);
  expect(html).toMatch(/<button[^>]*data-mark="open"[^>]*>Mark reviewed<\/button>/);
  expect(html).not.toContain('data-skip');
  expect(html).not.toContain('>Skip<');
  expect(Object.keys(await loadDeck())).not.toContain('requeue');
});
