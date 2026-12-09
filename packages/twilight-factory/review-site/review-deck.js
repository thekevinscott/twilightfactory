import { card } from '/card.js';
import { order, step } from '/deck.js';
import { escapeHtml } from '/html.js';

// The mod pane's review panel. The terminal shows the site's URL there (mod/hooks/review-view.tsx); the browser opens
// the deck itself, with its cards, previous and next, and back to the list (#2106).

const BACK = '← back';
const NO_REVIEWS = 'No review files in .tf/review/.';
const LOADING = 'Loading…';

const deckCard = deck => {
  const review = deck.reviews[deck.index];
  if (!review) {
    return `<p class="empty">${escapeHtml(deck.loaded ? NO_REVIEWS : LOADING)}</p>`;
  }
  const diff = deck.diffs.get(review.hash);
  return card(review, diff?.files ?? [], diff?.merge ?? null, deck.pullRequests.get(review.hash) ?? null);
};

export const reviewDeck = deck => {
  const last = Math.max(deck.reviews.length - 1, 0);
  const disabled = off => (off ? ' disabled' : '');
  return [
    '<div class="review-deck">',
    '<div class="deck-bar">',
    `<button type="button" class="plain back dim" data-back>${escapeHtml(BACK)}</button>`,
    '<nav class="deck-nav" aria-label="review deck">',
    `<button type="button" class="plain" data-deck-step="-1" aria-label="previous"${disabled(deck.index === 0)}>&larr;</button>`,
    `<button type="button" class="plain" data-deck-step="1" aria-label="next"${disabled(deck.index >= last)}>&rarr;</button>`,
    '</nav></div>',
    `<div class="deck-card">${deckCard(deck)}</div>`,
    '</div>',
  ].join('');
};

const getJson = async url => {
  const answer = await fetch(url).catch(() => undefined);
  return answer?.ok ? answer.json().catch(() => undefined) : undefined;
};

// Which card is open lives in this page alone, as the pane keeps its views in its session.
export const reviewPanel = draw => {
  let deck;
  const fetchCard = async (current, review) => {
    if (!review || current.diffs.has(review.hash)) {
      return;
    }
    current.diffs.set(review.hash, undefined);
    const hash = encodeURIComponent(review.hash);
    const [diff, pullRequest] = await Promise.all([
      review.commit ? getJson(`/api/reviews/${hash}/diff`) : undefined,
      review.target === 'pr' ? getJson(`/api/reviews/${hash}/pull-request`) : undefined,
    ]);
    current.diffs.set(review.hash, diff);
    current.pullRequests.set(review.hash, pullRequest);
    if (deck === current) {
      draw();
    }
  };
  const load = async () => {
    const current = deck;
    const shown = current.reviews[current.index]?.hash;
    const reviews = order((await getJson('/api/reviews')) ?? []);
    if (deck !== current) {
      return;
    }
    const kept = reviews.findIndex(review => review.hash === shown);
    Object.assign(current, { reviews, loaded: true, index: step(kept === -1 ? current.index : kept, 0, reviews.length) });
    draw();
    fetchCard(current, reviews[current.index]);
  };
  const open = () => {
    deck = { reviews: [], index: 0, loaded: false, diffs: new Map(), pullRequests: new Map() };
    draw();
    load();
  };
  const close = () => {
    deck = undefined;
    draw();
  };
  const move = delta => {
    deck.index = step(deck.index, delta, deck.reviews.length);
    draw();
    fetchCard(deck, deck.reviews[deck.index]);
  };
  const mark = async button => {
    button.disabled = true;
    await fetch(`/api/reviews/${encodeURIComponent(button.dataset.mark)}/reviewed`, { method: 'POST' }).catch(() => undefined);
    if (deck) {
      await load();
    }
  };
  const actions = {
    action: button => button.dataset.action === 'review' && open(),
    back: close,
    deckStep: button => move(Number(button.dataset.deckStep)),
    mark,
  };
  // True when the click was the panel's: the status row's review button, or a button inside the deck.
  const click = target => {
    const button = target.closest('button');
    const name = button && Object.keys(actions).find(key => key in button.dataset);
    if (!name || (name !== 'action' && !deck) || (name === 'action' && button.dataset.action !== 'review')) {
      return false;
    }
    actions[name](button);
    return true;
  };
  return { shown: () => deck !== undefined, html: () => reviewDeck(deck), click };
};
