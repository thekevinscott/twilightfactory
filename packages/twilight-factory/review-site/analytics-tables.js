import { escapeHtml } from '/html.js';

// As `tf throughput` prints a gap.
const gap = minutes => {
  if (minutes === null) {
    return '-';
  }
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

const KINDS = ['merges', 'issues', 'lines', 'gap', 'wait'];

const th = text => `<th>${text}</th>`;

// What `tf throughput` prints for its default week, newest day first (#2826, #2866).
const NOTHING = 'Nothing merged on main this week.';

export const throughputTable = days => {
  if (!days || days.length === 0) {
    return `<p class="empty">${NOTHING}</p>`;
  }
  const header = ['day', ...KINDS].map(th).join('');
  const row = day => {
    const values = [day.merges, day.issues, day.lines, gap(day.medianGapMinutes), gap(day.medianWaitMinutes)];
    const counts = KINDS.map((kind, index) => `<td data-kind="${kind}">${escapeHtml(String(values[index]))}</td>`).join('');
    return `<tr data-day="${escapeHtml(day.day)}"><td>${escapeHtml(day.day.slice(5))}</td>${counts}</tr>`;
  };
  return `<table class="throughput"><tr>${header}</tr>${days.toReversed().map(row).join('')}</table>`;
};

// How many times tf started each issue's and pull request's agent this week, the 20 most first (#3219).
const NO_STARTS = 'No agent started this week.';

export const agentsTable = agents => {
  if (!agents || agents.length === 0) {
    return `<p class="empty">${NO_STARTS}</p>`;
  }
  const header = ['agent', 'starts', 'restarts'].map(th).join('');
  const row = ({ target, starts, restarts }) =>
    `<tr data-target="${escapeHtml(target)}"><td>${escapeHtml(target)}</td><td data-kind="starts">${starts}</td><td data-kind="restarts">${restarts}</td></tr>`;
  return `<table class="agent-starts"><tr>${header}</tr>${agents.slice(0, 20).map(row).join('')}</table>`;
};

const SPENT = ['input', 'output', 'cacheRead', 'cacheWrite'];
const SPENT_HEADERS = ['input', 'output', 'cache read', 'cache write'];

// The tokens tf's agents spent this week, per day and per issue or pull request, as `tf throughput` prints them (#3213).
const spentTable = (rows, key, heading) => {
  const header = [heading, ...SPENT_HEADERS].map(th).join('');
  const row = entry => {
    const cells = SPENT.map(kind => `<td data-kind="${kind}">${escapeHtml(String(entry[kind]))}</td>`).join('');
    return `<tr data-${key}="${escapeHtml(entry[key])}"><td>${escapeHtml(entry[key])}</td>${cells}</tr>`;
  };
  return `<table class="spent"><tr>${header}</tr>${rows.map(row).join('')}</table>`;
};

export const tokensCard = tokens => {
  if (!tokens || tokens.days.length === 0) {
    return `<section class="card tokens"><h2>tokens</h2><p class="empty">No agent spent tokens this week.</p></section>`;
  }
  return `<section class="card tokens"><h2>tokens</h2>${spentTable(tokens.days.toReversed(), 'day', 'day')}${spentTable(tokens.agents, 'agent', 'agent')}</section>`;
};
