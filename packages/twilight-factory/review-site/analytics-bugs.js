import { escapeHtml } from '/html.js';

const th = text => `<th>${text}</th>`;

// Bugs filed and fixed, with tf's red issues apart, as `tf throughput` prints them (#3211).
const BUG_KINDS = [
  ['bugs-filed', 'bugsFiled', 'bugs filed'],
  ['bugs-fixed', 'bugsFixed', 'bugs fixed'],
  ['red-filed', 'redFiled', 'red filed'],
  ['red-fixed', 'redFixed', 'red fixed'],
];

const NO_BUGS = 'No bugs filed or fixed this week.';

export const bugsTable = days => {
  if (!days || days.length === 0) {
    return `<p class="empty">${NO_BUGS}</p>`;
  }
  const header = ['day', ...BUG_KINDS.map(([, , name]) => name)].map(th).join('');
  const row = day => {
    const counts = BUG_KINDS.map(([kind, key]) => `<td data-kind="${kind}">${escapeHtml(String(day[key]))}</td>`).join('');
    return `<tr data-day="${escapeHtml(day.day)}"><td>${escapeHtml(day.day.slice(5))}</td>${counts}</tr>`;
  };
  return `<table class="bugs"><tr>${header}</tr>${days.toReversed().map(row).join('')}</table>`;
};
