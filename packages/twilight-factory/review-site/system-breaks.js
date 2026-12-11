import { escapeHtml } from '/html.js';

// How often pull requests broke trains over the last day (#2817).
const BREAKS = [
  ['rode', 'rode'],
  ['culprits', 'culprits'],
  ['failed', 'trains failed'],
];

export const breaksList = breaks => {
  if (!breaks) {
    return '';
  }
  const rows = BREAKS.map(([kind, label]) => `<div data-kind="${kind}"><dt>${label}</dt><dd>${Number(breaks[kind])}</dd></div>`);
  const hours = escapeHtml(`last ${Number(breaks.hours)}h`);
  const period = `<span class="period">${hours}</span>`;
  return `<div class="breaks">${period}<dl>${rows.join('')}</dl></div>`;
};
