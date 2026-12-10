import { card } from './card.js';
import { done, order, step } from './deck.js';
import { expand } from './diff.js';
import { mountPane } from './pane-keys.js';

const NONE = 'No review files in .tf/review/.';
const main = document.querySelector('#reviews');
const back = document.querySelector('[data-step="-1"]');
const forward = document.querySelector('[data-step="1"]');
const markError = document.querySelector('.mark-error');
const levels = document.querySelector('.deck .levels');
// The review tab owns the URL and the arrow keys only while it is open (#2182).
const onTab = () => !main.closest('.tab').hidden;

let all = [];
// The deck the arrows step through: every card, or one level's when a level is picked (#2589).
let reviews = [];
let level = null;
let loaded = false;
let index = 0;
let shown = null;
// Each card's diff by hash, with what has been expanded in it.
let diffs = new Map();
// Each pr card's merge commit, null when the diff is only its own commit.
let merges = new Map();
const asked = new Set();
// Hashes of the cards expanded to their full diff.
const full = new Set();
// Files collapsed in each card, as hash:file, so a redraw keeps them shut.
const folded = new Set();
// Sections opened in each card, as hash:section, so a redraw keeps them open.
const opened = new Set();
let showHidden = false;

// The URL's fragment names the card on screen (#1947).
const fragment = () => decodeURIComponent(location.hash.slice(1));
const address = hash => `#${encodeURIComponent(hash)}`;

const narrow = () => {
  reviews = level === null ? all : all.filter(review => Number(review.level) === level);
};

const levelButton = (label, value) => {
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
  button.setAttribute('aria-pressed', String(level === value));
  button.addEventListener('click', () => pick(level === value ? null : value));
  return button;
};

const filters = () => {
  const present = [...new Set(all.map(review => Number(review.level)))].sort((a, b) => a - b);
  levels.replaceChildren(...(present.length === 0 ? [] : [levelButton('All', null)]), ...present.map(value => levelButton(`L${value}`, value)));
};

// Flags filed by one issue's or pull request's agent ride that one pull request, whatever their level.
const siblings = review =>
  /^(?:issue|pr) #\d+$/.test(review.source ?? '') && !done(review)
    ? all.filter(other => other.source === review.source && !done(other)).map(other => other.hash)
    : [];

const show = () => {
  shown = reviews[index]?.hash ?? null;
  filters();
  if (shown !== null && onTab() && fragment() !== shown) {
    history.replaceState(null, '', address(shown));
  }
  back.disabled = index === 0;
  forward.disabled = index >= reviews.length - 1;
  if (reviews.length === 0) {
    main.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: NONE }));
    return;
  }
  const review = reviews[index];
  main.innerHTML = card(review, diffs.get(review.hash), merges.get(review.hash), pullRequests.get(review.hash), {
    full: full.has(review.hash),
    showHidden,
    evidence: opened.has(`${review.hash}:evidence`),
    pullRequest: opened.has(`${review.hash}:pull-request`),
    siblings: siblings(review),
  });
  for (const file of main.querySelectorAll('details.diff')) {
    if (folded.has(`${review.hash}:${file.querySelector('summary').dataset.file}`)) {
      file.open = false;
    }
  }
  if (review.commit && !asked.has(review.hash)) {
    fetchDiff(review.hash);
  }
  if (review.target === 'pr' && !pullRequests.has(review.hash)) {
    showPullRequest(review);
  }
};

const fetchDiff = async hash => {
  asked.add(hash);
  const answer = await fetch(`/api/reviews/${encodeURIComponent(hash)}/diff`).catch(() => undefined);
  const body = answer?.ok ? await answer.json() : { files: [], merge: null };
  diffs.set(hash, body.files);
  merges.set(hash, body.merge);
  if (reviews[index]?.hash === hash) {
    show();
  }
};

// A pr card's merged pull request, read once per page load (#1507).
const pullRequests = new Map();
const showPullRequest = async review => {
  pullRequests.set(review.hash, undefined);
  const answer = await fetch(`/api/reviews/${encodeURIComponent(review.hash)}/pull-request`).catch(() => undefined);
  if (!answer?.ok) {
    return;
  }
  pullRequests.set(review.hash, await answer.json());
  if (shown === review.hash) {
    show();
  }
};

const move = delta => {
  index = step(index, delta, reviews.length);
  const hash = reviews[index]?.hash;
  if (hash !== undefined && hash !== fragment()) {
    history.pushState(null, '', address(hash));
  }
  show();
};

const pick = value => {
  level = value;
  narrow();
  const at = reviews.findIndex(review => review.hash === shown);
  index = at === -1 ? 0 : at;
  const hash = reviews[index]?.hash;
  if (hash !== undefined && hash !== fragment()) {
    history.pushState(null, '', address(hash));
  }
  show();
};

const follow = () => {
  const inDeck = reviews.some(review => review.hash === fragment());
  if (level !== null && !inDeck && all.some(review => review.hash === fragment())) {
    level = null;
    narrow();
  }
  const at = reviews.findIndex(review => review.hash === fragment());
  if (at !== -1 && at !== index) {
    index = at;
    show();
  }
};
globalThis.addEventListener('popstate', follow);
globalThis.addEventListener('hashchange', follow);

const load = async (prefer = null) => {
  const answer = await fetch('/api/reviews');
  const body = await answer.json();
  if (!answer.ok) {
    throw new Error(body.error ?? `the review list answered ${answer.status}`);
  }
  all = order(body);
  narrow();
  loaded = true;
  diffs = new Map();
  merges = new Map();
  asked.clear();
  const kept = reviews.findIndex(review => review.hash === (prefer ?? shown ?? fragment()));
  index = step(kept === -1 ? index : kept, 0, reviews.length);
  show();
};

back.addEventListener('click', () => move(-1));
forward.addEventListener('click', () => move(1));
main.addEventListener('change', event => {
  if (event.target.matches('[data-show-hidden]')) {
    showHidden = event.target.checked;
    show();
  }
});

document.addEventListener('keydown', event => {
  if (!onTab() || event.target.closest?.('input, textarea, select')) {
    return;
  }
  if (event.key === 'ArrowLeft') {
    move(-1);
  }
  if (event.key === 'ArrowRight') {
    move(1);
  }
});

main.addEventListener('click', event => {
  const more = event.target.closest('[data-expand]');
  const files = more && diffs.get(reviews[index]?.hash);
  if (!files) {
    return;
  }
  const which = Number(more.dataset.file);
  diffs.set(reviews[index].hash, files.with(which, expand(files[which], Number(more.dataset.hunk), more.dataset.expand)));
  show();
});

main.addEventListener(
  'toggle',
  event => {
    const section = event.target.dataset?.keep;
    if (section) {
      const key = `${reviews[index]?.hash}:${section}`;
      if (event.target.open) {
        opened.add(key);
      } else {
        opened.delete(key);
      }
      return;
    }
    const summary = event.target.matches?.('details.diff') && event.target.querySelector('summary');
    if (!summary) {
      return;
    }
    const key = `${reviews[index]?.hash}:${summary.dataset.file}`;
    if (event.target.open) {
      folded.delete(key);
    } else {
      folded.add(key);
    }
  },
  true,
);

main.addEventListener('click', event => {
  const button = event.target.closest('[data-view]');
  const files = button && diffs.get(reviews[index]?.hash);
  if (!files) {
    return;
  }
  event.preventDefault();
  const which = Number(button.dataset.file);
  diffs.set(reviews[index].hash, files.with(which, { ...files[which], view: button.dataset.view }));
  show();
});

main.addEventListener('click', event => {
  const toggle = event.target.closest('[data-full]');
  const hash = toggle && reviews[index]?.hash;
  if (!hash) {
    return;
  }
  if (!full.delete(hash)) {
    full.add(hash);
  }
  show();
});

main.addEventListener('click', async event => {
  const button = event.target.closest('[data-mark], [data-mark-all]');
  if (!button) {
    return;
  }
  button.disabled = true;
  markError.hidden = true;
  const marked = button.dataset.markAll === undefined ? [button.dataset.mark] : button.dataset.markAll.split(',');
  const fresh = review => !(done(review) || marked.includes(review.hash));
  const next = reviews.slice(index + 1).find(fresh) ?? reviews.find(fresh);
  const where =
    button.dataset.markAll === undefined
      ? `/api/reviews/${encodeURIComponent(button.dataset.mark)}/reviewed`
      : `/api/reviews/reviewed?hashes=${marked.map(encodeURIComponent).join(',')}`;
  const answer = await fetch(where, { method: 'POST' }).catch(() => undefined);
  if (!answer?.ok) {
    const body = await answer?.json().catch(() => ({}));
    const why = body?.error ?? (answer?.status === 404 ? 'its review file was not found' : `the loop answered ${answer?.status ?? 'nothing'}`);
    markError.textContent = `Mark reviewed failed: ${why}`;
    markError.hidden = false;
    button.disabled = false;
    return;
  }
  await load(next?.hash ?? null);
});

mountPane(document.querySelector('.mod-pane'), { statusCell: document.querySelector('.status-bar') });

globalThis.addEventListener('tf:tab', event => {
  if (event.detail === 'review' && loaded) {
    show();
  }
});

const reload = () =>
  load().catch(error => {
    main.textContent = error.message;
  });
reload();
import.meta.hot?.on('tf:reviews', reload);
