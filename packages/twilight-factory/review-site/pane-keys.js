import { failureRows } from '/failure-rows.js';
import { followLink } from '/links.js';
import { closeIssue, commandBar, discussPrompt, epicOf, issueAt, liveOf, rowOf, startIssue } from '/command-bar.js';
import { hasPullRequest, issueList, listRows, statusRow } from '/mod-pane.js';
import { hideWhen, htmlWriter } from '/html.js';
import { mountViews } from '/mod-pane-views.js';
import { mountLayouts } from '/pane-graph.js';
import { issueSlot } from '/pane-issue.js';
import { mountSearch } from '/pane-search.js';
import { mountToasts } from '/pane-toasts.js';
import { releaseButton } from '/pane-release.js';
import { FADE_MS, fadeColor, HOLD_MS, readPane, spinDots, ticker } from '/pane-motion.js';

// Polls tf's snapshot into `section`, and its status row into `statusCell`, the page's top row (#2181). The section gets the mod pane's keys (#2104): Up from
// the chat's empty prompt takes them, Escape gives them back. A click rings a row, as in the mod (#2245). Enter opens its issue in place of the list, as the
// mod's issue view takes over its pane, and back or Escape returns to the list with that row ringed (#2119). The command bar's buttons do the ringed row's
// keys. The ring and the open epics live in this page alone, as the pane keeps them in its session. The robot and gear open their views outside what a poll
// redraws, and the keys leave those views' inputs alone. A row that just closed stays a moment and fades, as the mod keeps its fade (#2123). / searches the
// list, the status button opens the run menu, and what tf says shows as toasts (#2109). Toggles at the top right swap in the issue graph (#2171).
export const mountPane = (section, { statusCell, pollMs = 3000 }) => {
  const open = new Set();
  const withClosed = new Set();
  const chat = document.querySelector('.chat');
  const prompt = chat?.querySelector('textarea');
  let snapshot = { issues: [] };
  let live = []; // The session's agents at work, which the rows and start agent follow as the mod's do (#2144).
  let ring;
  let justClosed = [];
  section.tabIndex = -1;
  section.innerHTML = [
    '<div class="pane-toasts dim" aria-live="polite"></div>',
    '<div class="pane-popover" hidden></div>',
    '<form class="pane-search" hidden><label>Search <input name="search" autocomplete="off" /></label></form>',
    '<div class="pane-list"></div>',
  ].join('');
  const [toasts, popover, search, list] = section.children;
  let views;
  const put = htmlWriter();
  let finder;
  const tell = mountToasts(toasts);
  const release = releaseButton({ row: statusCell, offered: () => snapshot.release, changed: () => draw(), tell });
  const kept = issues => finder?.kept(issues) ?? issues;
  const visible = () => ({ ...snapshot, issues: kept(snapshot.issues ?? []) });
  const fading = () => justClosed.filter(({ issue }) => kept([issue]).length > 0);
  const rows = () => listRows(visible().issues, open, withClosed);
  // The tick moves spinning dots and fading colours in place, so a click never lands on a row redrawn under it.
  const tick = () => {
    const now = Date.now();
    const left = justClosed.filter(({ start }) => now - start < HOLD_MS + FADE_MS);
    if (left.length !== justClosed.length) {
      justClosed = left;
      draw();
      return;
    }
    spinDots(section, now);
    const starts = new Map(justClosed.map(({ issue, start }) => [String(issue.number), start]));
    for (const each of section.querySelectorAll('[data-fade]')) {
      each.style.color = fadeColor(starts.get(each.dataset.fade) ?? now, now);
    }
  };
  const ticking = ticker(tick);
  const drawList = () => {
    if (layered.paint(shown.opened() !== undefined, visible().issues, live, ring)) {
      return;
    }
    if (shown.opened() === undefined) {
      // Drawn at a fixed time unless a row fades, so the spinning dots alone don't make each poll a change.
      const fades = fading();
      const at = fades.length > 0 ? Date.now() : 0;
      if (
        put(list, issueList(visible(), open, withClosed, ring, fades, at, live) + failureRows(snapshot) + commandBar(visible(), open, withClosed, ring, live))
      ) {
        spinDots(section, Date.now());
      }
      return;
    }
    shown.paint(html => put(list, html), list, snapshot.issues ?? [], live);
  };
  const draw = () => {
    put(statusCell, statusRow(snapshot, views?.opened(), ring, release.releasing()));
    hideWhen(search, !finder?.showing() || shown.opened() !== undefined);
    drawList();
    ticking(justClosed.length > 0 || section.querySelector('[data-spin]') !== null);
  };
  const shown = issueSlot({ changed: draw });
  const layered = mountLayouts({ list, put, changed: draw, open: number => show(number), ring: number => ringAt(`#${number}`) });
  views = mountViews({ popover, toast: tell, changed: draw });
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
  finder = mountSearch({
    form: search,
    changed: draw,
    leave: () => {
      const first = rows().find(({ toggle }) => !toggle);
      section.focus({ preventScroll: true });
      ringAt(first ? `#${first.issue.number}` : 'status');
    },
  });
  const openRing = () => {
    if (ring === 'status') {
      views.select('menu');
      return;
    }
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
    a: issue => startIssue(issue, tell, snapshot.issues ?? [], live),
    x: issue => closeIssue(issue, tell),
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
    if (finder.showing()) {
      finder.close();
      return;
    }
    ringAt(undefined);
    prompt?.focus();
  };
  // The list's keys; true when the key was one. Enter on a row focused by Tab opens that row.
  const LIST_KEYS = {
    ArrowUp: () => move(-1),
    ArrowDown: () => move(1),
    ArrowLeft: side,
    ArrowRight: side,
    Enter: openRing,
    '/': () => views.opened() || finder.open(),
    ...Object.fromEntries(Object.keys(ROW_KEYS).map(key => [key, () => rowKey(key)])),
  };
  const listKey = (key, target) => {
    const focused = key === 'Enter' && !target.closest('button') && target.closest('.issue-row');
    if (focused) {
      show(Number(focused.dataset.number));
      return true;
    }
    const act = Object.hasOwn(LIST_KEYS, key) ? LIST_KEYS[key] : undefined;
    act?.();
    return act !== undefined;
  };
  section.addEventListener('keydown', event => {
    const onLink = event.key === 'Enter' && event.target.closest('a');
    if (event.ctrlKey || event.metaKey || event.altKey || onLink || popover.contains(event.target) || search.contains(event.target)) {
      return;
    }
    if (event.key === 'Escape') {
      back();
    } else if (shown.opened() !== undefined || !(layered.key(event.key, event.target, ring) || listKey(event.key, event.target))) {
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
    if (popover.contains(event.target) || search.contains(event.target)) {
      return;
    }
    event.preventDefault();
    section.focus({ preventScroll: true });
  });
  statusCell.addEventListener('click', event => {
    const view = event.target.closest('[aria-expanded], [data-action="status"]');
    if (view) {
      views.select(view.dataset.action === 'status' ? 'menu' : view.dataset.action);
    }
  });
  section.addEventListener('click', event => {
    if (!(popover.contains(event.target) || followLink(event, show) || shown.click(event.target, shut) || layered.click(event.target))) {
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
    ringAt(at.dataset.ring);
  };
  // Focus leaves the section when an Enter on a focused row redraws it away, so Escape still has to close the issue.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && shown.opened() !== undefined && !section.contains(event.target) && !event.target.closest?.('input, textarea, select')) {
      shut();
    }
  });
  const load = async () => {
    const { snapshot: next, closed, body } = await readPane(snapshot, justClosed);
    snapshot = next;
    justClosed = [...justClosed, ...closed];
    if (body) {
      live = liveOf(body);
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
