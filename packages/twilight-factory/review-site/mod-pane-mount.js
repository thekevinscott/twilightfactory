import { issueList, statusRow } from '/mod-pane.js';
import { mountViews } from '/mod-pane-views.js';
import { reviewPanel } from '/review-deck.js';

// Polls tf's snapshot into `section`; a click on an epic's disclosure or its closed toggle opens or shuts it, kept in
// this page alone as the pane keeps it in its session. The robot and gear open their views outside what a poll redraws.
// Review opens the deck in the pane's place, and back returns.
export const mountPane = (section, { pollMs = 3000 } = {}) => {
  const open = new Set();
  const withClosed = new Set();
  let snapshot = { issues: [] };
  section.innerHTML =
    '<div class="pane-status"></div><p class="pane-notice dim" aria-live="polite"></p><div class="pane-popover" hidden></div><div class="pane-list"></div><div class="pane-deck"></div>';
  const [row, notice, popover, list, deck] = section.children;
  let views;
  const draw = () => {
    const reviewing = review.shown();
    notice.hidden = reviewing;
    row.innerHTML = reviewing ? '' : statusRow(snapshot, views?.opened());
    list.innerHTML = reviewing ? '' : issueList(snapshot, open, withClosed);
    deck.innerHTML = reviewing ? review.html() : '';
  };
  const review = reviewPanel(draw);
  views = mountViews({ popover, notice, changed: draw });
  const flip = (set, number) => {
    if (!set.delete(number)) {
      set.add(number);
    }
    draw();
  };
  section.addEventListener('click', event => {
    if (!review.click(event.target)) {
      return;
    }
    const opened = views.opened();
    if (opened) {
      views.select(opened);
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
    }
    const closed = event.target.closest('[data-closed]');
    if (closed) {
      flip(withClosed, Number(closed.dataset.closed));
    }
  });
  const load = async () => {
    const answer = await fetch('/api/state').catch(() => undefined);
    const body = answer ? await answer.json().catch(() => undefined) : undefined;
    snapshot = answer?.ok && body ? body : { issues: snapshot.issues, error: body?.error ?? "tf isn't running" };
    if (!review.shown()) {
      draw();
    }
  };
  const poll = () => load().finally(() => setTimeout(poll, pollMs));
  draw();
  poll();
};
