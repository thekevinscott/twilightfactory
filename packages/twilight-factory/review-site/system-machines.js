import { escapeHtml } from '/html.js';

import { diagramHtml } from './machine-diagram.js';

// The system and train machines as their READMEs draw them, drawn by mermaid as every machine on the site is (#2713),
// with the state each is in now lit, and the counts of issues, pull requests and agents in each of their states (#2534).

const caption = (name, current) => {
  const now = current ? ` <span class="now">${escapeHtml(current)}</span>` : '';
  return `<figcaption>${escapeHtml(name)}${now}</figcaption>`;
};

const machine = ({ name, diagram, current }, ready) =>
  diagram ? `<figure class="machine" data-machine="${escapeHtml(name)}">${caption(name, current)}${diagramHtml(diagram, current, ready)}</figure>` : '';

const entry = ([state, n]) => `<div data-state="${escapeHtml(state)}"><dt>${escapeHtml(state)}</dt><dd>${n}</dd></div>`;

const group = ([kind, counted]) => {
  const entries = Object.entries(counted).sort(([, a], [, b]) => b - a);
  const body = entries.length > 0 ? entries.map(entry).join('') : '<div><dt>none</dt></div>';
  return `<div class="count" data-kind="${escapeHtml(kind)}"><h3>${escapeHtml(kind)}</h3><dl>${body}</dl></div>`;
};

// `ready` redraws the tab once mermaid has drawn a diagram.
export const machinesView = ({ machines, counts }, ready) => {
  if (!machines) {
    return '';
  }
  const shown = counts ? `<div class="counts">${Object.entries(counts).map(group).join('')}</div>` : '';
  return `<div class="machines">${shown}${machines.map(each => machine(each, ready)).join('')}</div>`;
};
