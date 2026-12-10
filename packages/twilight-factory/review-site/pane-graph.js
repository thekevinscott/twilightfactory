import { hasPullRequest, pullRequestLabel, row } from '../mod/hooks/pane-look.ts';
import { markAtWork } from '../mod/hooks/live-marks.ts';
import { issueLead, span } from '/mod-pane.js';
import { hideWhen } from '/html.js';
import { mountCanvas } from '/system.js';

// The open issues as a graph of what blocks what (#2171): one node per issue, drawn as its pane row, and an edge from
// every open blocker to the issue it blocks. Blockers sit in the column left of what they block.

const WIDTH = 300;
const HEIGHT = 28;
const GAP_X = 64;
const GAP_Y = 12;
const PAD = 20;

const blockersOf = (issue, listed) => [...new Set(issue.blockedBy ?? [])].filter(number => number !== issue.number && listed.has(number));

// The longest chain of blockers above each issue; an issue in a cycle stops the walk where it loops.
const depths = (issues, listed) => {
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
    const above = blockersOf(issue, listed).map(number => depthOf(listed.get(number)));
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

const node = (issue, { x, y }, now, live) => {
  const style = {};
  const pr = pullRequestLabel(issue);
  const prStyle = hasPullRequest(issue) ? style : { dimColor: Boolean(pr) };
  return [
    `<button type="button" class="plain node" data-node="${issue.number}" style="left: ${x}px; top: ${y}px; inline-size: ${WIDTH}px; block-size: ${HEIGHT}px">`,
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

export const issueGraph = (issues, now = Date.now(), live = []) => {
  const open = [...issues]
    .map(markAtWork(live))
    .filter(issue => issue.state === 'open')
    .sort((a, b) => b.number - a.number);
  if (open.length === 0) {
    return { html: '', width: 0, height: 0 };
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
  const edges = open.flatMap(issue => blockersOf(issue, listed).map(from => edge(from, issue.number, at.get(from), at.get(issue.number))));
  const svg = `<svg class="edges" width="${width}" height="${height}" aria-hidden="true">${edges.join('')}</svg>`;
  return { html: svg + open.map(issue => node(issue, at.get(issue.number), now, live)).join(''), width, height };
};

const toggle = (name, layout) => `<button type="button" data-layout="${name}" aria-pressed="${layout === name}">${name}</button>`;

// The table and graph toggles at the list's top right, and the graph on the system view's canvas. Which one shows, and
// the pan and zoom, live on screen alone. `paint` is true when the graph took the list's place; `open` opens an issue.
export const mountLayouts = ({ list, put, changed, open }) => {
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
  return {
    // Writes only what changed, so a poll that brings nothing new leaves the pane alone (#2249).
    paint: (opened, issues, live) => {
      hideWhen(layouts, opened);
      put(layouts, toggle('table', layout) + toggle('graph', layout));
      const graphed = !opened && layout === 'graph';
      hideWhen(view, !graphed);
      hideWhen(list, graphed);
      if (!graphed) {
        put(canvas, '');
        return false;
      }
      put(list, '');
      // Drawn at a fixed time, as the table is: the tick spins the dots in place.
      const { html, width, height } = issueGraph(issues, 0, live);
      put(canvas, html);
      size('inlineSize', `${width}px`);
      size('blockSize', `${height}px`);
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
