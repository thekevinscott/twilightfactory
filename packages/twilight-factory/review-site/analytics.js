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

const SPENT = ['input', 'output', 'cacheRead', 'cacheWrite'];
const SPENT_HEADERS = ['input', 'output', 'cache read', 'cache write'];

// The tokens tf's agents spent this week, per day and per issue or pull request, as `tf throughput` prints them (#3213).
const spentTable = (rows, key, label) => {
  const header = [label, ...SPENT_HEADERS].map(th).join('');
  const row = entry => {
    const cells = SPENT.map(kind => `<td data-kind="${kind}">${escapeHtml(String(entry[kind]))}</td>`).join('');
    return `<tr data-${key}="${escapeHtml(entry[key])}"><td>${escapeHtml(entry[key])}</td>${cells}</tr>`;
  };
  return `<table class="spent"><tr>${header}</tr>${rows.map(row).join('')}</table>`;
};

const tokensCard = tokens => {
  if (!tokens || tokens.days.length === 0) {
    return `<section class="card tokens"><h2>tokens</h2><p class="empty">No agent spent tokens this week.</p></section>`;
  }
  return `<section class="card tokens"><h2>tokens</h2>${spentTable(tokens.days.toReversed(), 'day', 'day')}${spentTable(tokens.agents, 'agent', 'agent')}</section>`;
};

export const analyticsView = ({ throughput, tokens }) =>
  `<section class="card"><h2>throughput</h2>${throughputTable(throughput)}</section>${tokensCard(tokens)}`;

// The numbers move only when something merges, so a slow poll is enough.
export const mountAnalytics = (view, { pollMs = 60_000 } = {}) => {
  let drawn;
  const show = html => {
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
    show(analyticsView(body));
  };
  const poll = () =>
    load()
      .catch(error => show(`<p class="empty">${escapeHtml(error.message)}</p>`))
      .finally(() => setTimeout(poll, pollMs));
  poll();
};
