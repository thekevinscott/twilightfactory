import { hasPullRequest, pullRequestLabel, row } from '../mod/hooks/pane-look.ts';
import { markAtWork, spins } from '../mod/hooks/live-marks.ts';
import { issueLead, span } from '/mod-pane.js';
import { hideWhen } from '/html.js';
import { boardLoading, issueBoard, mountBoardDrag, trainRiders } from '/pane-board.js';
import { mountCanvas } from '/system.js';

// The open issues in columns by status, left to right as work moves (#2597), each drawn as its pane row, and an edge
// from every blocked issue to each open blocker (#2171, #2615). The pane knows nothing of trains, so every open pull
// request with no agent on it and no conflict shares one review column.

const WIDTH = 300;
const HEIGHT = 28;
const HEAD = 20;
const GAP_X = 64;
const GAP_Y = 12;
const PAD = 20;

const COLUMNS = [
  ['waiting', 'Waiting'],
  ['working', 'Working'],
  ['fixing', 'Fixing'],
  ['review', 'Review'],
];

const AGENT_STATUSES = new Set(['WORKING', 'DELIVERING']);
const FIX_STATUSES = new Set(['CONFLICTED', 'TESTS_FAILED']);

const columnOf = (issue, live) => {
  const agent = Boolean(issue.atWork) || spins(live)(issue) || AGENT_STATUSES.has(issue.status);
  if (hasPullRequest(issue)) {
    return agent || FIX_STATUSES.has(issue.status) ? 2 : 3;
  }
  return agent ? 1 : 0;
};

const columnX = column => PAD + column * (WIDTH + GAP_X);

const blockersOf = (issue, listed) => [...new Set(issue.blockedBy ?? [])].filter(number => number !== issue.number && listed.has(number));

const node = (issue, { x, y }, now, live, ring) => {
  const style = {};
  const ringed = ring === `#${issue.number}` ? ' ringed' : '';
  const pr = pullRequestLabel(issue);
  const prStyle = hasPullRequest(issue) ? style : { dimColor: Boolean(pr) };
  return [
    `<button type="button" class="plain node${ringed}" data-node="${issue.number}" style="left: ${x}px; top: ${y}px; inline-size: ${WIDTH}px; block-size: ${HEIGHT}px">`,
    issueLead(issue, style, now, live),
    span('title', row(issue), style),
    span('pr', pr, prStyle),
    '</button>',
  ].join('');
};

// Left to right between columns, right to left back to an earlier one, and a loop out the right side within one.
const edge = (from, to, { x: x1, y: y1 }, { x: x2, y: y2 }) => {
  const [sy, ey] = [y1 + HEIGHT / 2, y2 + HEIGHT / 2];
  if (x1 === x2) {
    const [x, out] = [x1 + WIDTH, x1 + WIDTH + GAP_X / 2];
    return `<path data-edge="${from}-${to}" d="M ${x} ${sy} C ${out} ${sy}, ${out} ${ey}, ${x} ${ey}" />`;
  }
  const [sx, ex] = x2 > x1 ? [x1 + WIDTH, x2] : [x1, x2 + WIDTH];
  const bend = (ex - sx) / 2;
  return `<path data-edge="${from}-${to}" d="M ${sx} ${sy} C ${sx + bend} ${sy}, ${ex - bend} ${ey}, ${ex} ${ey}" />`;
};

const head = ([name, label], column) =>
  `<div class="column-head" data-column="${name}" style="left: ${columnX(column)}px; top: ${PAD}px; inline-size: ${WIDTH}px; block-size: ${HEAD}px">${label}</div>`;

export const issueGraph = (issues, now = Date.now(), live = [], ring = '') => {
  const open = [...issues]
    .map(markAtWork(live))
    .filter(issue => issue.state === 'open')
    .sort((a, b) => b.number - a.number);
  if (open.length === 0) {
    return { html: '', width: 0, height: 0, at: new Map() };
  }
  const listed = new Map(open.map(issue => [issue.number, issue]));
  const counts = COLUMNS.map(() => 0);
  const at = new Map();
  for (const issue of open) {
    const column = columnOf(issue, live);
    at.set(issue.number, { x: columnX(column), y: PAD + HEAD + GAP_Y + counts[column] * (HEIGHT + GAP_Y) });
    counts[column] += 1;
  }
  const width = PAD * 2 + COLUMNS.length * WIDTH + (COLUMNS.length - 1) * GAP_X;
  const height = PAD * 2 + HEAD + Math.max(...counts) * (HEIGHT + GAP_Y);
  const edges = open.flatMap(issue => blockersOf(issue, listed).map(to => edge(issue.number, to, at.get(issue.number), at.get(to))));
  const svg = `<svg class="edges" width="${width}" height="${height}" aria-hidden="true">${edges.join('')}</svg>`;
  const nodes = open.map(issue => node(issue, at.get(issue.number), now, live, ring)).join('');
  return { html: svg + COLUMNS.map(head).join('') + nodes, width, height, at };
};

// The node an arrow rings from `ring` (#2428): Up and Down stay in the column, Left and Right go to the nearest node in
// the next column. A ring on no node starts at the first column's top node.
const stepFrom = (at, ring, key) => {
  const places = [...at].map(([number, { x, y }]) => ({ number, x, y }));
  const byPlace = (a, b) => a.x - b.x || a.y - b.y;
  const from = places.find(({ number }) => ring === `#${number}` || ring?.startsWith(`#${number}:`));
  if (!from) {
    return places.sort(byPlace)[0]?.number;
  }
  const vertical = key === 'ArrowUp' || key === 'ArrowDown';
  const ahead = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1;
  const candidates = vertical ? places.filter(({ x, y }) => x === from.x && (y - from.y) * ahead > 0) : places.filter(({ x }) => (x - from.x) * ahead > 0);
  const distance = place => (vertical ? 0 : Math.abs(place.x - from.x) * 1e6) + Math.abs(place.y - from.y);
  return (candidates.sort((a, b) => distance(a) - distance(b) || a.y - b.y)[0] ?? from).number;
};

const GRAPH_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter']);

const toggle = (name, layout) => `<button type="button" data-layout="${name}" aria-pressed="${layout === name}">${name}</button>`;

// The table, graph and board toggles at the list's top right, the graph on the system view's canvas, and the board
// (#2689). Which one shows, and the pan and zoom, live on screen alone. `paint` is true when the graph took the list's place; `open` opens an issue
// and `ringNode` rings one. `tell` toasts what a drag on the board did.
export const mountLayouts = ({ list, put, changed, open, ring: ringNode, tell }) => {
  const layouts = Object.assign(document.createElement('div'), { className: 'pane-layouts' });
  const view = Object.assign(document.createElement('div'), { className: 'pane-graph', hidden: true });
  view.setAttribute('aria-label', 'issue graph');
  const board = Object.assign(document.createElement('div'), { className: 'pane-board', hidden: true });
  board.setAttribute('aria-label', 'issue board');
  mountBoardDrag(board, tell);
  list.before(layouts);
  list.after(view, board);
  const riders = trainRiders(changed);
  const canvas = mountCanvas(view);
  const size = (property, value) => {
    if (canvas.style[property] !== value) {
      canvas.style[property] = value;
    }
  };
  let layout = 'table';
  let shownAt;
  return {
    // Writes only what changed, so a poll that brings nothing new leaves the pane alone (#2249).
    paint: (opened, issues, live, ring, iceboxed = []) => {
      hideWhen(layouts, opened);
      put(layouts, toggle('table', layout) + toggle('graph', layout) + toggle('board', layout));
      const graphed = !opened && layout === 'graph';
      const boarded = !opened && layout === 'board';
      hideWhen(view, !graphed);
      hideWhen(board, !boarded);
      hideWhen(list, graphed || boarded);
      if (boarded) {
        shownAt = undefined;
        put(canvas, '');
        put(list, '');
        const onTrains = riders();
        put(board, onTrains ? issueBoard(issues, iceboxed, live, onTrains) : boardLoading());
        return true;
      }
      put(board, '');
      if (!graphed) {
        shownAt = undefined;
        put(canvas, '');
        return false;
      }
      put(list, '');
      // Drawn at a fixed time, as the table is: the tick spins the dots in place.
      const { html, width, height, at } = issueGraph(issues, 0, live, ring);
      shownAt = at;
      put(canvas, html);
      size('inlineSize', `${width}px`);
      size('blockSize', `${height}px`);
      return true;
    },
    // While the graph shows, the arrows ring its nodes and Enter opens the ringed one, never a hidden row (#2428). True
    // when the key was one.
    key: (key, target, ring) => {
      if (!(shownAt && GRAPH_KEYS.has(key))) {
        return false;
      }
      if (key !== 'Enter') {
        const number = stepFrom(shownAt, ring, key);
        if (number !== undefined) {
          ringNode(number);
        }
        return true;
      }
      const number = Number.parseInt(target.closest('[data-node]')?.dataset.node ?? ring?.slice(1), 10);
      if (shownAt.has(number)) {
        open(number);
      }
      return true;
    },
    // A press on a toggle or a node; true when it was one.
    click: target => {
      const picked = target.closest('[data-layout]');
      if (picked) {
        ({ layout } = picked.dataset);
        changed();
        return true;
      }
      const clicked = target.closest('[data-node]');
      if (clicked) {
        open(Number(clicked.dataset.node));
      }
      return clicked !== null;
    },
  };
};
