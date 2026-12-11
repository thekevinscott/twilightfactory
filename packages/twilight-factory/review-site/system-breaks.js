import { span } from './system-html.js';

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
  const period = span('period', `last ${Number(breaks.hours)}h`);
  return `<div class="breaks">${period}<dl>${rows.join('')}</dl></div>`;
};
