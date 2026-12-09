import { escapeHtml } from '/html.js';
import { issueView } from '/issue.js';
import { issueList, statusRow } from '/mod-pane.js';
import { mountViews } from '/mod-pane-views.js';
import { FADE_MS, fadeColor, HOLD_MS, SPIN_MS, spinFrame } from '/pane-motion.js';
import { reviewPanel } from '/review-deck.js';

const LOADING = 'Loading…';

const empty = text => `<p class="empty">${escapeHtml(text)}</p>`;

const issueBody = (detail, issues, failure) => {
  if (failure) {
    return empty(failure);
  }
  return detail ? issueView(detail, issues) : empty(LOADING);
};

const answered = async answer => {
  const body = await answer.json();
  if (!answer.ok) {
    throw new Error(body.error ?? `tf's loop answered ${answer.status}`);
  }
  return body;
};

// A failed read counts as fixed, as the mod's does.
const closedStatus = async number => {
  const answer = await fetch(`/api/issue?number=${number}`).catch(() => undefined);
  const body = answer?.ok ? await answer.json().catch(() => undefined) : undefined;
  return body?.stateReason === 'not_planned' ? 'CLOSED' : 'MERGED';
};

// Polls tf's pane snapshot into `section`; a click on an epic's disclosure or its closed toggle opens or shuts it, kept
// in this page alone as the pane keeps it in its session. So is a row that just closed, as the mod keeps its fade. The
// robot and gear open their views outside what a poll redraws. A row's click or Enter swaps the list for that issue, as
// the mod's issue view takes over its pane, and back or Esc returns to the list (#2119). Review opens the deck in
// the pane's place, and back returns.
export const mountPane = (section, { pollMs = 3000 } = {}) => {
  const open = new Set();
  const withClosed = new Set();
  let snapshot = { issues: [] };
  let justClosed = [];
  let ticking;
  // The issue on screen, its read, and what its start agent press answered.
  let opened;
  let detail;
  let failure;
  let asked;
  section.innerHTML =
    '<div class="pane-status"></div><p class="pane-notice dim" aria-live="polite"></p><div class="pane-popover" hidden></div><div class="pane-list"></div><div class="pane-deck"></div>';
  const [row, notice, popover, list, deck] = section.children;
  let views;
  // The tick moves spinning dots and fading colours in place, so a click never lands on a row redrawn under it.
  const tick = () => {
    const now = Date.now();
    const left = justClosed.filter(({ start }) => now - start < HOLD_MS + FADE_MS);
    if (left.length !== justClosed.length) {
      justClosed = left;
      draw();
      return;
    }
    for (const dot of section.querySelectorAll('[data-spin]')) {
      dot.textContent = spinFrame(now);
    }
    const starts = new Map(justClosed.map(({ issue, start }) => [String(issue.number), start]));
    for (const each of section.querySelectorAll('[data-fade]')) {
      each.style.color = fadeColor(starts.get(each.dataset.fade) ?? now, now);
    }
  };
  const drawList = () => {
    if (opened === undefined) {
      list.innerHTML = issueList(snapshot, open, withClosed, justClosed, Date.now());
      return;
    }
    list.innerHTML = `<hr class="rule" /><div class="issue-view">${issueBody(detail, snapshot.issues ?? [], failure)}</div>`;
    const button = list.querySelector('[data-start]');
    if (button && asked) {
      button.disabled = true;
      button.textContent = asked;
    }
  };
  const stopTicking = () => {
    clearInterval(ticking);
    ticking = undefined;
  };
  const draw = () => {
    const reviewing = review.shown();
    notice.hidden = reviewing;
    deck.innerHTML = reviewing ? review.html() : '';
    if (reviewing) {
      row.innerHTML = '';
      list.innerHTML = '';
      stopTicking();
      return;
    }
    row.innerHTML = statusRow(snapshot, views?.opened());
    drawList();
    const moving = justClosed.length > 0 || section.querySelector('[data-spin]') !== null;
    if (moving && ticking === undefined) {
      ticking = setInterval(tick, SPIN_MS);
    } else if (!moving && ticking !== undefined) {
      stopTicking();
    }
  };
  const review = reviewPanel(draw);
  views = mountViews({ popover, notice, changed: draw });
  const flip = (set, number) => {
    if (!set.delete(number)) {
      set.add(number);
    }
    draw();
  };
  const readIssue = async number => {
    const read = await fetch(`/api/issue?number=${number}`)
      .then(answered)
      .then(
        body => ({ body }),
        error => ({ failed: error.message }),
      );
    if (opened !== number) {
      return;
    }
    detail = read.body ?? detail;
    failure = read.body ? undefined : read.failed;
    draw();
  };
  const show = number => {
    opened = number;
    detail = undefined;
    failure = undefined;
    asked = undefined;
    draw();
    void readIssue(number);
  };
  const back = () => {
    const number = opened;
    opened = undefined;
    draw();
    list.querySelector(`.issue-row[data-number="${number}"]`)?.focus();
  };
  const startAgent = async number => {
    asked = 'starting agent…';
    draw();
    await fetch(`/api/issues/${number}/start`, { method: 'POST' })
      .then(answered)
      .then(
        () => {
          asked = 'agent asked';
        },
        error => {
          asked = undefined;
          failure = `no agent: ${error.message}`;
        },
      );
    if (opened === number) {
      draw();
    }
  };
  section.addEventListener('click', event => {
    if (!review.click(event.target)) {
      return;
    }
    const shown = views.opened();
    if (shown) {
      views.select(shown);
    }
  });
  row.addEventListener('click', event => {
    const view = event.target.closest('[aria-expanded]');
    if (view) {
      views.select(view.dataset.action);
    }
  });
  list.addEventListener('click', event => {
    const epic = event.target.closest('[data-epic]');
    if (epic) {
      flip(open, Number(epic.dataset.epic));
      return;
    }
    const closed = event.target.closest('[data-closed]');
    if (closed) {
      flip(withClosed, Number(closed.dataset.closed));
      return;
    }
    if (event.target.closest('[data-back]')) {
      back();
      return;
    }
    if (event.target.closest('[data-start]') && opened !== undefined && !asked) {
      void startAgent(opened);
      return;
    }
    const issue = event.target.closest('.issue-row');
    if (issue) {
      show(Number(issue.dataset.number));
    }
  });
  list.addEventListener('keydown', event => {
    const issue = event.key === 'Enter' && !event.target.closest('button') && event.target.closest('.issue-row');
    if (issue) {
      event.preventDefault();
      show(Number(issue.dataset.number));
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && opened !== undefined && !event.target.closest?.('input, textarea, select')) {
      back();
    }
  });
  const trackClosed = async (previous, current) => {
    const still = new Set(current.map(({ number }) => number));
    const known = new Set(justClosed.map(({ issue }) => issue.number));
    const left = previous.filter(({ number }) => !(still.has(number) || known.has(number)));
    const statuses = await Promise.all(left.map(({ number }) => closedStatus(number)));
    const start = Date.now();
    justClosed = [...justClosed, ...left.map(({ atWork: _, ...issue }, i) => ({ issue: { ...issue, state: 'closed', status: statuses[i] }, start }))];
  };
  const load = async () => {
    const answer = await fetch('/api/pane').catch(() => undefined);
    const body = answer ? await answer.json().catch(() => undefined) : undefined;
    const state = body?.state;
    if (answer?.ok && state && !state.error) {
      await trackClosed(snapshot.error ? [] : (snapshot.issues ?? []), state.issues ?? []);
      snapshot = state;
    } else {
      snapshot = { issues: snapshot.issues, error: state?.error ?? body?.error ?? "tf isn't running" };
    }
    if (opened === undefined) {
      if (!review.shown()) {
        draw();
      }
      return;
    }
    await readIssue(opened);
  };
  const poll = () => load().finally(() => setTimeout(poll, pollMs));
  draw();
  poll();
};
