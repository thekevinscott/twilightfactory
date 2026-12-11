import { escapeHtml } from '/html.js';
import { machinesView } from './system-machines.js';
import { followSystem, readSystem } from './system-stream.js';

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

export const analyticsView = ({ throughput }) => `<section class="card"><h2>throughput</h2>${throughputTable(throughput)}</section>`;

// The throughput beside the machines' diagrams and counts, which left the trains tab (#3238). The numbers move only
// when something merges, so a slow poll is enough; the machines follow the loop's one stream (#2701).
export const mountAnalytics = (view, { pollMs = 60_000 } = {}) => {
  let throughput = '';
  let machines = '';
  let drawn;
  const show = () => {
    const html = throughput + machines;
    if (html !== drawn) {
      view.innerHTML = html;
      drawn = html;
    }
  };
  const load = async () => {
    const answer = await fetch('/api/analytics');
    const body = await answer.json();
    if (!answer.ok) {
      throw new Error(body.error ?? `the analytics view answered ${answer.status}`);
    }
    throughput = analyticsView(body);
  };
  const poll = () =>
    load()
      .catch(error => {
        throughput = `<p class="empty">${escapeHtml(error.message)}</p>`;
      })
      .then(show)
      .finally(() => setTimeout(poll, pollMs));
  let streamed = false;
  const drawMachines = body => {
    machines = machinesView(body);
    show();
  };
  poll();
  // The stream may have drawn something newer while the first read was out.
  readSystem()
    .then(body => streamed || drawMachines(body))
    .catch(() => undefined);
  followSystem(body => {
    streamed = true;
    drawMachines(body);
  });
};
