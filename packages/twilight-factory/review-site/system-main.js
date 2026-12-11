import { escapeHtml } from '/html.js';

const span = (name, text) => `<span class="${name}">${escapeHtml(text)}</span>`;

// How often pull requests broke trains over the last day (#2817).
const BREAKS = [
  ['rode', 'rode'],
  ['culprits', 'culprits'],
  ['failed', 'trains failed'],
];

const breaksList = breaks => {
  if (!breaks) {
    return '';
  }
  const rows = BREAKS.map(([kind, label]) => `<div data-kind="${kind}"><dt>${label}</dt><dd>${Number(breaks[kind])}</dd></div>`);
  const period = span('period', `last ${Number(breaks.hours)}h`);
  return `<div class="breaks">${period}<dl>${rows.join('')}</dl></div>`;
};

// Main's state as tf's pane shows it (#2408); under trains that is always passing (#1924).
export const mainCard = (main, breaks) => {
  const health = main ? `<p>${span('health', main.label)}</p>` : '';
  const tone = main?.tone ? ` data-tone="${escapeHtml(main.tone)}"` : '';
  return `<section class="main"${tone}><h2>main</h2>${health}${breaksList(breaks)}</section>`;
};
