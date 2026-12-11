import { chartsHtml, drawCharts } from './analytics-charts.js';
import { escapeHtml } from '/html.js';

// As `tf throughput` prints a gap.
const gap = minutes => {
  if (minutes === null) {
    return '-';
  }
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

const KINDS = ['merges', 'issues', 'lines', 'gap'];

const th = text => `<th>${text}</th>`;

// What `tf throughput` prints for its default week, newest day first (#2826, #2866).
const NOTHING = 'Nothing merged on main this week.';

const throughputTable = days => {
  if (!days || days.length === 0) {
    return `<p class="empty">${NOTHING}</p>`;
  }
  const header = ['day', ...KINDS].map(th).join('');
  const row = day => {
    const values = [day.merges, day.issues, day.lines, gap(day.medianGapMinutes)];
    const counts = KINDS.map((kind, index) => `<td data-kind="${kind}">${escapeHtml(String(values[index]))}</td>`).join('');
    return `<tr data-day="${escapeHtml(day.day)}"><td>${escapeHtml(day.day.slice(5))}</td>${counts}</tr>`;
  };
  return `<table class="throughput"><tr>${header}</tr>${days.toReversed().map(row).join('')}</table>`;
};

// The charts sit beside the table they draw from (#3207).
export const analyticsView = ({ throughput }) =>
  `<section class="card"><h2>throughput</h2><div class="throughput-views">${throughputTable(throughput)}${throughput?.length ? chartsHtml(throughput) : ''}</div></section>`;

// The numbers move only when something merges, so a slow poll is enough.
export const mountAnalytics = (view, { pollMs = 60_000 } = {}) => {
  let drawn;
  const show = (html, days = []) => {
    if (html !== drawn) {
      view.innerHTML = html;
      drawn = html;
      if (days.length > 0) {
        drawCharts(view, days);
      }
    }
  };
  const load = async () => {
    const answer = await fetch('/api/analytics');
    const body = await answer.json();
    if (!answer.ok) {
      throw new Error(body.error ?? `the analytics view answered ${answer.status}`);
    }
    show(analyticsView(body), body.throughput ?? []);
  };
  const poll = () =>
    load()
      .catch(error => show(`<p class="empty">${escapeHtml(error.message)}</p>`))
      .finally(() => setTimeout(poll, pollMs));
  poll();
};
