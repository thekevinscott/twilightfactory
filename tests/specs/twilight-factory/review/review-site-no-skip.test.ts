import { expect, test } from 'vitest';

// #1946: the deck's arrows already move between cards, so a card has no Skip button (it came in with #1506).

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

test('A review card has Mark reviewed and no Skip button', async () => {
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
