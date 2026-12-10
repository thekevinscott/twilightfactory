import { hasPullRequest, pullRequestLabel, row } from '../mod/hooks/pane-look.ts';
import { markAtWork } from '../mod/hooks/live-marks.ts';
import { issueLead, span } from '/mod-pane.js';
import { hideWhen } from '/html.js';
import { mountCanvas } from '/system.js';

// The open issues as a graph of what blocks what (#2171): one node per issue, drawn as its pane row, and an edge from
// every blocked issue to each open blocker. A blocked issue sits in the column left of its blockers (#2615).

const WIDTH = 300;
const HEIGHT = 28;
const GAP_X = 64;
const GAP_Y = 12;
const PAD = 20;

const blockersOf = (issue, listed) => [...new Set(issue.blockedBy ?? [])].filter(number => number !== issue.number && listed.has(number));

// The longest chain of issues waiting on each issue; an issue in a cycle stops the walk where it loops.
const depths = (issues, listed) => {
  const waiting = new Map(issues.map(issue => [issue.number, []]));
  for (const issue of issues) {
    for (const number of blockersOf(issue, listed)) {
      waiting.get(number).push(issue);
    }
  }
  const found = new Map();
  const walking = new Set();
  const depthOf = issue => {
    if (found.has(issue.number)) {
      return found.get(issue.number);
    }
    if (walking.has(issue.number)) {
      return -1;
    }
    walking.add(issue.number);
    const above = waiting.get(issue.number).map(depthOf);
    walking.delete(issue.number);
    const depth = Math.max(-1, ...above) + 1;
    found.set(issue.number, depth);
    return depth;
  };
  for (const issue of issues) {
    depthOf(issue);
  }
  return found;
};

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

const edge = (from, to, { x: x1, y: y1 }, { x: x2, y: y2 }) => {
  const [sx, sy, ex, ey] = [x1 + WIDTH, y1 + HEIGHT / 2, x2, y2 + HEIGHT / 2];
  const bend = (ex - sx) / 2;
  return `<path data-edge="${from}-${to}" d="M ${sx} ${sy} C ${sx + bend} ${sy}, ${ex - bend} ${ey}, ${ex} ${ey}" />`;
};

export const issueGraph = (issues, now = Date.now(), live = [], ring = '') => {
  const open = [...issues]
    .map(markAtWork(live))
    .filter(issue => issue.state === 'open')
    .sort((a, b) => b.number - a.number);
  if (open.length === 0) {
    return { html: '', width: 0, height: 0, at: new Map() };
  }
  const listed = new Map(open.map(issue => [issue.number, issue]));
  const depth = depths(open, listed);
  const columns = [];
  const at = new Map();
  for (const issue of open) {
    const column = depth.get(issue.number);
    columns[column] = (columns[column] ?? 0) + 1;
    at.set(issue.number, { x: PAD + column * (WIDTH + GAP_X), y: PAD + (columns[column] - 1) * (HEIGHT + GAP_Y) });
  }
  const width = PAD * 2 + columns.length * WIDTH + (columns.length - 1) * GAP_X;
  const height = PAD * 2 + Math.max(...columns.filter(Boolean)) * (HEIGHT + GAP_Y) - GAP_Y;
  const edges = open.flatMap(issue => blockersOf(issue, listed).map(to => edge(issue.number, to, at.get(issue.number), at.get(to))));
  const svg = `<svg class="edges" width="${width}" height="${height}" aria-hidden="true">${edges.join('')}</svg>`;
  return { html: svg + open.map(issue => node(issue, at.get(issue.number), now, live, ring)).join(''), width, height, at };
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

// The table and graph toggles at the list's top right, and the graph on the system view's canvas. Which one shows, and
// the pan and zoom, live on screen alone. `paint` is true when the graph took the list's place; `open` opens an issue
// and `ringNode` rings one.
export const mountLayouts = ({ list, put, changed, open, ring: ringNode }) => {
  const layouts = Object.assign(document.createElement('div'), { className: 'pane-layouts' });
  const view = Object.assign(document.createElement('div'), { className: 'pane-graph', hidden: true });
  view.setAttribute('aria-label', 'issue graph');
  list.before(layouts);
  list.after(view);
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
    paint: (opened, issues, live, ring) => {
      hideWhen(layouts, opened);
      put(layouts, toggle('table', layout) + toggle('graph', layout));
      const graphed = !opened && layout === 'graph';
      hideWhen(view, !graphed);
      hideWhen(list, graphed);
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
