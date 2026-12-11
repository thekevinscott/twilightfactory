import { escapeHtml } from '/html.js';

// The system and train machines as their READMEs draw them, top down, with the state each is in now ringed, and the
// counts of issues, pull requests and agents in each of their states (#2534).

const CHAR_PX = 7;
const LINE_PX = 16;
const PAD_X = 10;
const PAD_Y = 6;
const GAP_X = 24;
const GAP_Y = 36;
const MARGIN = 8;

// An action is a node named in capitals, as the READMEs name every state a machine returns.
const ACTION = /^[A-Z_]+$/;

const outgoing = edges => {
  const out = new Map();
  for (const edge of edges) {
    out.set(edge.from, [...(out.get(edge.from) ?? []), edge]);
  }
  return out;
};

// Arrows that close a loop, found walking from the first node; they point back up the page.
const backEdges = (nodes, edges) => {
  const out = outgoing(edges);
  const back = new Set();
  const seen = new Set();
  const onPath = new Set();
  const walk = id => {
    seen.add(id);
    onPath.add(id);
    const leaving = out.get(id) ?? [];
    for (const edge of leaving) {
      if (onPath.has(edge.to)) {
        back.add(edge);
      } else if (!seen.has(edge.to)) {
        walk(edge.to);
      }
    }
    onPath.delete(id);
  };
  for (const { id } of nodes) {
    if (!seen.has(id)) {
      walk(id);
    }
  }
  return back;
};

// Each node one row below the furthest of its parents.
const rows = (nodes, edges) => {
  const back = backEdges(nodes, edges);
  const parents = new Map();
  for (const edge of edges) {
    if (!back.has(edge)) {
      parents.set(edge.to, [...(parents.get(edge.to) ?? []), edge.from]);
    }
  }
  const depth = new Map();
  const depthOf = id => {
    if (!depth.has(id)) {
      depth.set(id, Math.max(0, ...(parents.get(id) ?? []).map(parent => depthOf(parent) + 1)));
    }
    return depth.get(id);
  };
  const grouped = [];
  for (const node of nodes) {
    const row = depthOf(node.id);
    grouped[row] = [...(grouped[row] ?? []), node];
  }
  return grouped.filter(Boolean);
};

const sized = node => {
  const lines = node.label.split('\n');
  return { ...node, lines, width: Math.max(...lines.map(line => line.length)) * CHAR_PX + PAD_X * 2, height: lines.length * LINE_PX + PAD_Y * 2 };
};

const layout = ({ nodes, edges }) => {
  const layered = rows(nodes.map(sized), edges);
  const widths = layered.map(row => row.reduce((sum, node) => sum + node.width, 0) + (row.length - 1) * GAP_X);
  const width = Math.max(...widths) + MARGIN * 2;
  const at = new Map();
  let y = MARGIN;
  for (const [index, row] of layered.entries()) {
    let x = (width - widths[index]) / 2;
    const tall = Math.max(...row.map(({ height }) => height));
    for (const node of row) {
      at.set(node.id, { ...node, x, y: y + (tall - node.height) / 2 });
      x += node.width + GAP_X;
    }
    y += tall + GAP_Y;
  }
  return { at, width, height: y - GAP_Y + MARGIN };
};

const tspan = (cx, line, index) => {
  const dy = index === 0 ? LINE_PX - 4 : LINE_PX;
  return `<tspan x="${cx}" dy="${dy}">${escapeHtml(line)}</tspan>`;
};

const lineText = (lines, cx, top) => `<text x="${cx}" y="${top}" text-anchor="middle">${lines.map((line, index) => tspan(cx, line, index)).join('')}</text>`;

const drawNode = ({ id, label, lines, decision, x, y, width, height }, current) => {
  const action = !decision && ACTION.test(label);
  const names = ['node', decision ? 'decision' : 'step', label === current ? 'current' : ''].filter(Boolean).join(' ');
  const state = action ? ` data-state="${escapeHtml(label)}"` : '';
  const radius = decision ? height / 2 : 4;
  const box = `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" />`;
  return `<g class="${names}" data-node="${escapeHtml(id)}"${state}>${box}${lineText(lines, x + width / 2, y + PAD_Y)}</g>`;
};

const drawEdge = ({ from, to, label }, at) => {
  const a = at.get(from);
  const b = at.get(to);
  if (!(a && b)) {
    return '';
  }
  const down = b.y > a.y;
  const [x1, y1] = [a.x + a.width / 2, a.y + a.height];
  const [x2, y2] = [b.x + b.width / 2, down ? b.y : b.y + b.height];
  const bend = Math.max(GAP_Y / 2, Math.abs(y2 - y1) / 2);
  const path = `<path d="M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - (down ? bend : -bend)}, ${x2} ${y2}" marker-end="url(#arrow)" />`;
  const said = label ? `<text class="label" x="${(x1 + x2) / 2 + 4}" y="${y1 + GAP_Y / 2}">${escapeHtml(label)}</text>` : '';
  return `<g class="edge">${path}${said}</g>`;
};

const ARROW =
  '<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 0 L 8 4 L 0 8 z" /></marker></defs>';

const caption = (name, current) => {
  const now = current ? ` <span class="now">${escapeHtml(current)}</span>` : '';
  return `<figcaption>${escapeHtml(name)}${now}</figcaption>`;
};

const machine = ({ name, nodes, edges, current }) => {
  if (nodes.length === 0) {
    return '';
  }
  const { at, width, height } = layout({ nodes, edges });
  const drawn = [...edges.map(edge => drawEdge(edge, at)), ...[...at.values()].map(node => drawNode(node, current))].join('');
  const svg = `<svg class="diagram" viewBox="0 0 ${width} ${height}" width="${width}" role="img" aria-label="${escapeHtml(name)} machine">${ARROW}${drawn}</svg>`;
  return `<figure class="machine" data-machine="${escapeHtml(name)}">${caption(name, current)}${svg}</figure>`;
};

const entry = ([state, n]) => `<div data-state="${escapeHtml(state)}"><dt>${escapeHtml(state)}</dt><dd>${n}</dd></div>`;

const group = ([kind, counted]) => {
  const entries = Object.entries(counted).sort(([, a], [, b]) => b - a);
  const body = entries.length > 0 ? entries.map(entry).join('') : '<div><dt>none</dt></div>';
  return `<div class="count" data-kind="${escapeHtml(kind)}"><h3>${escapeHtml(kind)}</h3><dl>${body}</dl></div>`;
};

export const machinesView = ({ machines, counts }) => {
  if (!machines) {
    return '';
  }
  const shown = counts ? `<div class="counts">${Object.entries(counts).map(group).join('')}</div>` : '';
  return `<div class="machines">${shown}${machines.map(machine).join('')}</div>`;
};
