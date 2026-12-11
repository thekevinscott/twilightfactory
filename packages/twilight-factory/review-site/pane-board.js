import { hasPullRequest, pullRequestLabel, row } from '../mod/hooks/pane-look.ts';
import { markAtWork, spins } from '../mod/hooks/live-marks.ts';
import { issueLead, span } from '/mod-pane.js';
import { escapeHtml } from '/html.js';
import { still } from '/system-motion.js';

// The open and iceboxed issues as a kanban board (#2689): one column per place on an issue's way through tf, left to
// right, with an epic's open sub-issues grouped under its name in whichever column each is in.

const COLUMNS = [
  ['icebox', 'Icebox'],
  ['waiting', 'Waiting'],
  ['working', 'Agent working'],
  ['review', 'Pull request open'],
  ['train', 'Riding a train'],
];

const AGENT_STATUSES = new Set(['WORKING', 'DELIVERING']);

const columnOf = (issue, live, riders) => {
  if (issue.iceboxed) {
    return 'icebox';
  }
  if ((issue.pullRequests ?? []).some(number => riders.has(number))) {
    return 'train';
  }
  if (issue.atWork || spins(live)(issue) || AGENT_STATUSES.has(issue.status)) {
    return 'working';
  }
  return hasPullRequest(issue) ? 'review' : 'waiting';
};

const card = (issue, live) => {
  const pr = pullRequestLabel(issue);
  return [
    `<button type="button" class="plain board-card" data-card="${issue.number}" data-node="${issue.number}">`,
    issueLead(issue, {}, 0, live),
    span('title', row(issue)),
    pr ? span('pr', pr, hasPullRequest(issue) ? {} : { dimColor: true }) : '',
    '</button>',
  ].join('');
};

const newestFirst = (a, b) => b.number - a.number;

export const boardLoading = () => `<p class="empty">${escapeHtml('loading…')}</p>`;

// `riders` holds the pull requests on a train, from the system view's read.
export const issueBoard = (issues, iceboxed, live = [], riders = new Set()) => {
  const top = [...issues, ...iceboxed]
    .map(markAtWork(live))
    .filter(issue => issue.state === 'open')
    .sort(newestFirst);
  const columns = new Map(COLUMNS.map(([name]) => [name, []]));
  for (const issue of top) {
    columns.get(columnOf(issue, live, riders)).push(card(issue, live));
    const groups = new Map();
    const subs = (issue.subIssues ?? []).filter(each => each.state === 'open').sort(newestFirst);
    for (const sub of subs) {
      const name = columnOf(sub, live, riders);
      groups.set(name, [...(groups.get(name) ?? []), card(sub, live)]);
    }
    for (const [name, cards] of groups) {
      columns.get(name).push(`<div class="board-epic" data-epic="${issue.number}"><h4>${escapeHtml(row(issue))}</h4>${cards.join('')}</div>`);
    }
  }
  const column = ([name, label]) => `<section class="board-column" data-column="${name}"><h3>${escapeHtml(label)}</h3>${columns.get(name).join('')}</section>`;
  return `<div class="board">${COLUMNS.map(column).join('')}</div>`;
};

const READ_MS = 3000;

const sameSet = (a, b) => a?.size === b.size && [...b].every(number => a.has(number));

// The pull requests riding a train, read from the loop's system view at most every few seconds while the board shows:
// undefined until the first read ends, so no card shows in the wrong column first. A failed first read leaves none on
// a train. `changed` redraws once a read brings a different set.
export const trainRiders = changed => {
  let riders;
  let readAt = 0;
  const read = async () => {
    readAt = Date.now();
    const answer = await fetch('/api/system').catch(() => undefined);
    const body = answer?.ok ? await answer.json().catch(() => undefined) : undefined;
    const next = body ? new Set((body.lanes ?? []).flatMap(lane => (lane.riders ?? []).map(({ number }) => number))) : (riders ?? new Set());
    if (!sameSet(riders, next)) {
      riders = next;
      changed();
    }
  };
  return () => {
    if (Date.now() - readAt >= READ_MS) {
      void read();
    }
    return riders;
  };
};

const SLIDE_MS = 600;
const EASE = 'cubic-bezier(0.45, 0, 0.25, 1)';

const cardPlaces = board => new Map([...board.querySelectorAll('.board-card')].map(shown => [shown.dataset.card, shown.getBoundingClientRect()]));

// Writes the board's html through `put`, and slides each card that moved from where it sat before (#2878). A card can
// show twice when listed both on its own and as a sub-issue, so only one shown once is slid.
export const redrawBoard = (board, html, put) => {
  const before = still() ? new Map() : cardPlaces(board);
  if (!put(board, html) || before.size === 0) {
    return;
  }
  const counts = new Map();
  for (const shown of board.querySelectorAll('.board-card')) {
    counts.set(shown.dataset.card, (counts.get(shown.dataset.card) ?? 0) + 1);
  }
  for (const shown of board.querySelectorAll('.board-card')) {
    const from = before.get(shown.dataset.card);
    if (!from || counts.get(shown.dataset.card) > 1) {
      continue;
    }
    const to = shown.getBoundingClientRect();
    const [dx, dy] = [from.left - to.left, from.top - to.top];
    if (Math.abs(dx) >= 1) {
      shown.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)`, zIndex: 1 },
          { transform: 'none', zIndex: 1 },
        ],
        { duration: SLIDE_MS, easing: EASE },
      );
    }
  }
};
