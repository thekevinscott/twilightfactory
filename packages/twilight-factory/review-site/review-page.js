import { card } from './card.js';
import { order, step } from './deck.js';
import { expand } from './diff.js';
import { mountPane } from './pane-keys.js';

const NONE = 'No review files in .tf/review/.';
const main = document.querySelector('#reviews');
const back = document.querySelector('[data-step="-1"]');
const forward = document.querySelector('[data-step="1"]');
const showHidden = document.querySelector('[data-show-hidden]');
const markError = document.querySelector('.mark-error');
// The review tab owns the URL and the arrow keys only while it is open (#2182).
const onTab = () => !main.closest('.tab').hidden;

let reviews = [];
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
// File an issue's open text boxes, by hash, with what has been typed in each.
const drafts = new Map();

// The URL's fragment names the card on screen (#1947).
const fragment = () => decodeURIComponent(location.hash.slice(1));
const address = hash => `#${encodeURIComponent(hash)}`;

const show = () => {
  shown = reviews[index]?.hash ?? null;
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
    showHidden: showHidden.checked,
    draft: drafts.get(review.hash),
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

const follow = () => {
  const at = reviews.findIndex(review => review.hash === fragment());
  if (at !== -1 && at !== index) {
    index = at;
    show();
  }
};
globalThis.addEventListener('popstate', follow);
globalThis.addEventListener('hashchange', follow);

const load = async () => {
  const answer = await fetch('/api/reviews');
  const body = await answer.json();
  if (!answer.ok) {
    throw new Error(body.error ?? `the review list answered ${answer.status}`);
  }
  reviews = order(body);
  loaded = true;
  diffs = new Map();
  merges = new Map();
  asked.clear();
  const kept = reviews.findIndex(review => review.hash === (shown ?? fragment()));
  index = step(kept === -1 ? index : kept, 0, reviews.length);
  show();
};

back.addEventListener('click', () => move(-1));
forward.addEventListener('click', () => move(1));
showHidden.addEventListener('change', show);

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

const post = async (name, hash, path, init) => {
  markError.hidden = true;
  const answer = await fetch(`/api/reviews/${encodeURIComponent(hash)}/${path}`, { method: 'POST', ...init }).catch(() => undefined);
  if (answer?.ok) {
    return true;
  }
  const body = await answer?.json().catch(() => ({}));
  const why = body?.error ?? (answer?.status === 404 ? 'its review file was not found' : `the loop answered ${answer?.status ?? 'nothing'}`);
  markError.textContent = `${name} failed: ${why}`;
  markError.hidden = false;
  return false;
};

main.addEventListener('click', async event => {
  const button = event.target.closest('[data-mark]');
  if (!button) {
    return;
  }
  button.disabled = true;
  if (await post('Mark reviewed', button.dataset.mark, 'reviewed')) {
    await load();
    return;
  }
  button.disabled = false;
});

const closeDraft = hash => {
  drafts.delete(hash);
  show();
};

main.addEventListener('click', event => {
  const open = event.target.closest('[data-file-issue]');
  if (open) {
    const hash = open.dataset.fileIssue;
    drafts.set(hash, drafts.get(hash) ?? '');
    show();
    main.querySelector('[data-issue-form] textarea')?.focus();
    return;
  }
  const cancel = event.target.closest('[data-cancel-issue]');
  if (cancel) {
    closeDraft(cancel.closest('[data-issue-form]').dataset.issueForm);
  }
});

main.addEventListener('input', event => {
  const form = event.target.closest('[data-issue-form]');
  if (form) {
    drafts.set(form.dataset.issueForm, event.target.value);
  }
});

main.addEventListener('keydown', event => {
  const form = event.key === 'Escape' && event.target.closest('[data-issue-form]');
  if (form) {
    event.preventDefault();
    closeDraft(form.dataset.issueForm);
  }
});

main.addEventListener('submit', async event => {
  const form = event.target.closest('[data-issue-form]');
  if (!form) {
    return;
  }
  event.preventDefault();
  const textarea = form.querySelector('textarea');
  const text = textarea.value.trim();
  if (!text) {
    textarea.focus();
    return;
  }
  const submit = form.querySelector('button');
  submit.disabled = true;
  const hash = form.dataset.issueForm;
  const init = { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) };
  if (await post('File an issue', hash, 'issue', init)) {
    drafts.delete(hash);
    await load();
    return;
  }
  submit.disabled = false;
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
