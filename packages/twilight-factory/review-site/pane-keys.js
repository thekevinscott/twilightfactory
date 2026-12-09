import { failureRows } from '/failure-rows.js';
import { commandBar, discussPrompt, epicOf, isEpic, issueAt, rowOf, startable } from '/command-bar.js';
import { hasPullRequest, issueList, listRows, statusRow } from '/mod-pane.js';
import { mountViews } from '/mod-pane-views.js';
import { issueSlot } from '/pane-issue.js';
import { closedSince, FADE_MS, fadeColor, HOLD_MS, SPIN_MS, spinFrame } from '/pane-motion.js';

const ARROWS = { ArrowUp: -1, ArrowDown: 1 };

// Polls tf's snapshot into `section` and gives it the mod pane's keys (#2104): Up from the chat's empty prompt takes them,
// Escape gives them back. A click or Enter opens a row's issue in place of the list, as the mod's issue view takes over
// its pane, and back or Escape returns to the list with that row ringed (#2119). The command bar's buttons do the ringed
// row's keys. The ring and the open epics live in this page alone, as the pane keeps them in its session. The robot and
// gear open their views outside what a poll redraws, and the keys leave those views' inputs alone. A row that just
// closed stays a moment and fades, as the mod keeps its fade (#2123).
export const mountPane = (section, { pollMs = 3000 } = {}) => {
  const open = new Set();
  const withClosed = new Set();
  const chat = document.querySelector('.chat');
  const prompt = chat?.querySelector('textarea');
  let snapshot = { issues: [] };
  let ring;
  let justClosed = [];
  let ticking;
  section.tabIndex = -1;
  section.innerHTML =
    '<div class="pane-status"></div><p class="pane-notice dim" aria-live="polite"></p><div class="pane-popover" hidden></div><div class="pane-list"></div>';
  const [row, notice, popover, list] = section.children;
  let views;
  const rows = () => listRows(snapshot.issues ?? [], open, withClosed);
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
    if (shown.opened() === undefined) {
      list.innerHTML =
        issueList(snapshot, open, withClosed, ring, justClosed, Date.now()) + failureRows(snapshot) + commandBar(snapshot, open, withClosed, ring);
      return;
    }
    shown.paint(list, snapshot.issues ?? []);
  };
  const draw = () => {
    row.innerHTML = statusRow(snapshot, views?.opened(), ring);
    drawList();
    const moving = justClosed.length > 0 || section.querySelector('[data-spin]') !== null;
    if (moving && ticking === undefined) {
      ticking = setInterval(tick, SPIN_MS);
    } else if (!moving && ticking !== undefined) {
      clearInterval(ticking);
      ticking = undefined;
    }
  };
  const shown = issueSlot({ changed: draw });
  views = mountViews({ popover, notice, changed: draw });
  const flip = (set, number) => {
    if (!set.delete(number)) {
      set.add(number);
    }
    draw();
  };
  const show = number => {
    ring = `#${number}`;
    section.focus({ preventScroll: true });
    shown.open(number);
  };
  const shut = () => {
    section.focus({ preventScroll: true });
    shown.shut();
  };
  const tell = text => {
    notice.textContent = text;
  };
  const post = async (path, done, failed) => {
    const answer = await fetch(path, { method: 'POST' }).catch(() => undefined);
    tell(answer?.ok ? done : failed);
  };
  const stops = () => ['status', ...rows().map(({ issue, epic, toggle }) => (toggle ? `closed:${epic}` : `#${issue.number}`))];
  const ringAt = key => {
    ring = key;
    draw();
  };
  const take = () => {
    const newest = rows().find(({ issue, epic, toggle }) => !toggle && epic === undefined && issue.state !== 'closed');
    section.focus({ preventScroll: true });
    ringAt(newest ? `#${newest.issue.number}` : 'status');
  };
  const move = delta => {
    const all = stops();
    const at = all.indexOf(rowOf(ring));
    ringAt(all[Math.max(0, Math.min(all.length - 1, at === -1 ? 0 : at + delta))]);
  };
  const side = () => {
    const issue = issueAt(snapshot.issues ?? [], ring);
    if (issue && hasPullRequest(issue)) {
      ringAt(ring.endsWith(':pr') ? rowOf(ring) : `${ring}:pr`);
    }
  };
  const openRing = () => {
    if (ring?.startsWith('closed:')) {
      flip(withClosed, Number(ring.slice('closed:'.length)));
      return;
    }
    const issue = issueAt(snapshot.issues ?? [], ring);
    if (!issue) {
      return;
    }
    if (ring.endsWith(':pr') && snapshot.repo) {
      window.open(`https://github.com/${snapshot.repo}/pull/${issue.pullRequests[0]}`, '_blank', 'noreferrer');
      return;
    }
    show(issue.number);
  };
  // The row keys, as mod/hooks/keys.ts's agentKey, closeKey, discussKey and expandKey do them.
  const ROW_KEYS = {
    a: issue => {
      if (issue.state === 'open' && (isEpic(issue) || startable(issue))) {
        tell(`tf: starting #${issue.number}…`);
        void post(`/api/issues/${issue.number}/start`, `tf: claimed #${issue.number}`, `tf: couldn't claim #${issue.number}`);
      }
    },
    x: issue => {
      if (issue.state !== 'open') {
        return;
      }
      const prs = issue.pullRequests ?? [];
      const query = prs.length > 0 ? `?pullRequests=${prs.join(',')}` : '';
      tell(`tf: closing #${issue.number}…`);
      const also = prs.map(pr => ` and PR #${pr}`).join('');
      void post(`/api/issues/${issue.number}/close${query}`, `tf: closed #${issue.number}${also}`, `tf: couldn't close #${issue.number}`);
    },
    d: issue => {
      const form = chat?.querySelector('form');
      if (issue.asking && prompt && form) {
        prompt.value = discussPrompt(snapshot.repo, issue);
        form.requestSubmit();
      }
    },
    e: () => {
      const epic = epicOf(rows(), ring);
      if (epic === undefined) {
        return;
      }
      // Shutting an epic from a sub-issue's row hides that row, so the ring goes up to the epic.
      if (open.has(epic)) {
        ring = `#${epic}`;
      }
      flip(open, epic);
    },
  };
  const rowKey = key => {
    const issue = issueAt(snapshot.issues ?? [], ring);
    if (issue) {
      ROW_KEYS[key](issue);
    }
  };
  // Escape shuts an open view or issue first, then gives the keys back to the prompt.
  const back = () => {
    if (shown.opened() !== undefined) {
      shut();
      return;
    }
    if (views.opened()) {
      views.select(views.opened());
      return;
    }
    ringAt(undefined);
    prompt?.focus();
  };
  // The list's keys; true when the key was one. Enter on a row focused by Tab opens that row.
  const listKey = (key, target) => {
    const focused = key === 'Enter' && !target.closest('button') && target.closest('.issue-row');
    if (focused) {
      show(Number(focused.dataset.number));
    } else if (key in ARROWS) {
      move(ARROWS[key]);
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      side();
    } else if (key === 'Enter') {
      openRing();
    } else if (key in ROW_KEYS) {
      rowKey(key);
    } else {
      return false;
    }
    return true;
  };
  section.addEventListener('keydown', event => {
    const onLink = event.key === 'Enter' && event.target.closest('a');
    if (event.ctrlKey || event.metaKey || event.altKey || onLink || popover.contains(event.target)) {
      return;
    }
    if (event.key === 'Escape') {
      back();
    } else if (shown.opened() !== undefined || !listKey(event.key, event.target)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
  prompt?.addEventListener('keydown', event => {
    if (event.key === 'ArrowUp' && prompt.value === '' && !(event.ctrlKey || event.shiftKey || event.metaKey || event.altKey)) {
      event.preventDefault();
      take();
    }
  });
  // The section keeps the keys through a click: a focused button would go with the next redraw.
  section.addEventListener('mousedown', event => {
    if (popover.contains(event.target)) {
      return;
    }
    event.preventDefault();
    section.focus({ preventScroll: true });
  });
  row.addEventListener('click', event => {
    const view = event.target.closest('[aria-expanded]');
    if (view) {
      views.select(view.dataset.action);
    }
  });
  section.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (link && !popover.contains(link)) {
      if (link.dataset.issue) {
        event.preventDefault();
        show(Number(link.dataset.issue));
      }
      return;
    }
    if (!(popover.contains(event.target) || shown.click(event.target, shut))) {
      listClick(event.target);
    }
  });
  const listClick = target => {
    const command = target.closest('[data-key]');
    if (command) {
      rowKey(command.dataset.key);
      return;
    }
    const epic = target.closest('[data-epic]');
    if (epic) {
      ring = `#${epic.dataset.epic}`;
      flip(open, Number(epic.dataset.epic));
      return;
    }
    const closed = target.closest('[data-closed]');
    if (closed) {
      flip(withClosed, Number(closed.dataset.closed));
    }
    const at = target.closest('[data-ring]');
    if (!at || at.classList.contains('status-row')) {
      return;
    }
    if (at.classList.contains('issue-row')) {
      show(Number(at.dataset.number));
      return;
    }
    ringAt(at.dataset.ring);
  };
  // Focus leaves the section when an Enter on a focused row redraws it away, so Escape still has to close the issue.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && shown.opened() !== undefined && !section.contains(event.target) && !event.target.closest?.('input, textarea, select')) {
      shut();
    }
  });
  const load = async () => {
    const answer = await fetch('/api/pane').catch(() => undefined);
    const body = answer ? await answer.json().catch(() => undefined) : undefined;
    const state = body?.state;
    if (answer?.ok && state && !state.error) {
      const closed = await closedSince(snapshot.error ? [] : (snapshot.issues ?? []), state.issues ?? [], justClosed);
      justClosed = [...justClosed, ...closed];
      snapshot = state;
    } else {
      snapshot = { issues: snapshot.issues, error: state?.error ?? body?.error ?? "tf isn't running" };
    }
    if (shown.opened() === undefined) {
      draw();
      return;
    }
    await shown.refresh();
  };
  const poll = () => load().finally(() => setTimeout(poll, pollMs));
  draw();
  poll();
};
