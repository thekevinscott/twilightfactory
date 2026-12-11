import { escapeHtml } from '/html.js';
import { breaksList } from './system-breaks.js';
import { span } from './system-html.js';

// As `tf throughput` prints a gap.
const gap = minutes => {
  if (minutes === null) {
    return '-';
  }
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

const KINDS = ['merges', 'issues', 'lines', 'gap'];

const th = text => `<th>${text}</th>`;

// What `tf throughput` prints, newest day first (#2826).
const throughputTable = days => {
  if (!days || days.length === 0) {
    return '';
  }
  const header = ['day', ...KINDS].map(th).join('');
  const row = day => {
    const values = [day.merges, day.issues, day.lines, gap(day.medianGapMinutes)];
    const counts = KINDS.map((kind, index) => `<td data-kind="${kind}">${escapeHtml(String(values[index]))}</td>`).join('');
    return `<tr data-day="${escapeHtml(day.day)}"><td>${escapeHtml(day.day.slice(5))}</td>${counts}</tr>`;
  };
  return `<table class="throughput"><tr>${header}</tr>${days.toReversed().map(row).join('')}</table>`;
};

// Main's state as tf's pane shows it (#2408); under trains that is always passing (#1924).
export const mainCard = (main, days, breaks) => {
  const health = main ? `<p>${span('health', main.label)}</p>` : '';
  const tone = main?.tone ? ` data-tone="${escapeHtml(main.tone)}"` : '';
  return `<section class="main"${tone}><h2>main</h2>${health}${throughputTable(days)}${breaksList(breaks)}</section>`;
};
