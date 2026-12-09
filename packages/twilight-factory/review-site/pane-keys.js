import { commandBar, discussPrompt, epicOf, isEpic, issueAt, rowOf, startable } from '/command-bar.js';
import { hasPullRequest, issueList, listRows, statusRow } from '/mod-pane.js';
import { mountViews } from '/mod-pane-views.js';

const ARROWS = { ArrowUp: -1, ArrowDown: 1 };

// Polls tf's snapshot into `section` and gives it the mod pane's keys (#2104): Up from the chat's empty prompt takes them,
// Escape gives them back. A click rings a row, a double click opens it, and the command bar's buttons do its keys. The
// ring and the open epics live in this page alone, as the pane keeps them in its session. The robot and gear open their
// views outside what a poll redraws, and the keys leave those views' inputs alone.
export const mountPane = (section, { pollMs = 3000 } = {}) => {
  const open = new Set();
  const withClosed = new Set();
  const chat = document.querySelector('.chat');
  const prompt = chat?.querySelector('textarea');
  let snapshot = { issues: [] };
  let ring;
  section.tabIndex = -1;
  section.innerHTML =
    '<div class="pane-status"></div><p class="pane-notice dim" aria-live="polite"></p><div class="pane-popover" hidden></div><div class="pane-list"></div>';
  const [row, notice, popover, list] = section.children;
  let views;
  const rows = () => listRows(snapshot.issues ?? [], open, withClosed);
  const draw = () => {
    row.innerHTML = statusRow(snapshot, views?.opened(), ring);
    list.innerHTML = issueList(snapshot, open, withClosed, ring) + commandBar(snapshot, open, withClosed, ring);
  };
  views = mountViews({ popover, notice, changed: draw });
  const flip = (set, number) => {
    if (!set.delete(number)) {
      set.add(number);
    }
    draw();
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
    location.assign(`/issues/${issue.number}/`);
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
  // Escape shuts an open view first, then gives the keys back to the prompt.
  const back = () => {
    if (views.opened()) {
      views.select(views.opened());
      return;
    }
    ringAt(undefined);
    prompt?.focus();
  };
  section.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || popover.contains(event.target)) {
      return;
    }
    const { key } = event;
    if (key in ARROWS) {
      move(ARROWS[key]);
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      side();
    } else if (key === 'Enter') {
      openRing();
    } else if (key === 'Escape') {
      back();
    } else if (key in ROW_KEYS) {
      rowKey(key);
    } else {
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
    if (popover.contains(event.target)) {
      return;
    }
    const command = event.target.closest('[data-key]');
    if (command) {
      rowKey(command.dataset.key);
      return;
    }
    const epic = event.target.closest('[data-epic]');
    if (epic) {
      flip(open, Number(epic.dataset.epic));
    }
    const closed = event.target.closest('[data-closed]');
    if (closed) {
      flip(withClosed, Number(closed.dataset.closed));
    }
    const at = event.target.closest('[data-ring]');
    if (at && !at.classList.contains('status-row')) {
      ringAt(at.dataset.ring);
    }
  });
  section.addEventListener('dblclick', event => {
    if (event.target.closest('.issue-row') && !event.target.closest('[data-epic]')) {
      openRing();
    }
  });
  const load = async () => {
    const answer = await fetch('/api/state').catch(() => undefined);
    const body = answer ? await answer.json().catch(() => undefined) : undefined;
    snapshot = answer?.ok && body ? body : { issues: snapshot.issues, error: body?.error ?? "tf isn't running" };
    draw();
  };
  const poll = () => load().finally(() => setTimeout(poll, pollMs));
  draw();
  poll();
};
