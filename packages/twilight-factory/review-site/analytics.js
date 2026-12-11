import { escapeHtml } from '/html.js';
import { bugsTable } from './analytics-bugs.js';
import { queueChart, queueFigure } from './analytics-queue.js';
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

const tokensCard = tokens => {
  if (!tokens || tokens.days.length === 0) {
    return `<section class="card tokens"><h2>tokens</h2><p class="empty">No agent spent tokens this week.</p></section>`;
  }
  return `<section class="card tokens"><h2>tokens</h2>${spentTable(tokens.days.toReversed(), 'day', 'day')}${spentTable(tokens.agents, 'agent', 'agent')}</section>`;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Each zoom sums the events into buckets that start on the machine's local minute, hour, day or Monday (#3214, #3206).
const ZOOMS = {
  minute: { span: 2 * HOUR, floor: at => at.setSeconds(0, 0), next: at => at.setTime(at.getTime() + MINUTE) },
  hour: { span: 2 * DAY, floor: at => at.setMinutes(0, 0, 0), next: at => at.setTime(at.getTime() + HOUR) },
  day: { span: 28 * DAY, floor: at => at.setHours(0, 0, 0, 0), next: at => at.setDate(at.getDate() + 1) },
  week: {
    span: 28 * DAY,
    floor: at => {
      at.setDate(at.getDate() - ((at.getDay() + 6) % 7));
      at.setHours(0, 0, 0, 0);
    },
    next: at => at.setDate(at.getDate() + 7),
  },
};
const ORDER = Object.keys(ZOOMS);

const METRICS = [
  ['merges', () => 1],
  ['issues', event => (event.issue ? 1 : 0)],
  ['lines', event => event.lines],
];

const buckets = (zoom, now) => {
  const { span, floor, next } = ZOOMS[zoom];
  const at = new Date(now - span);
  floor(at);
  const starts = [];
  for (; at.getTime() <= now; next(at)) {
    starts.push(at.getTime());
  }
  return starts;
};

// Chart.js is large, so it loads with the first chart rather than with the page, as mermaid does.
let loaded;
const chartJs = () => {
  loaded ??= import('chart.js/auto').then(({ default: Chart }) => Chart);
  return loaded;
};

const pad = value => String(value).padStart(2, '0');
const localDay = at => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const localTime = start => {
  const at = new Date(start);
  return `${localDay(at)} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
};
const TICKS = {
  minute: at => localTime(at).slice(11),
  hour: at => localTime(at).slice(5),
  day: at => localTime(at).slice(5, 10),
  week: at => localTime(at).slice(5, 10),
};

const sums = (value, events, starts) => {
  const totals = starts.map(() => 0);
  for (const event of events) {
    const at = Date.parse(event.at);
    const index = starts.findLastIndex(start => start <= at);
    if (index >= 0) {
      totals[index] += value(event);
    }
  }
  return totals;
};

// The canvas names the buckets that hold something, for a reader without the picture.
const label = (name, zoom, totals, starts) => {
  const points = totals.flatMap((sum, index) => (sum === 0 ? [] : [`${localTime(starts[index])} ${sum}`]));
  return `${name} per ${zoom}: ${points.length > 0 ? points.join(', ') : 'none'}`;
};

const series = (events, zoom, now) => {
  const starts = buckets(zoom, now);
  return { starts, metrics: METRICS.map(([name, value]) => ({ name, totals: sums(value, events ?? [], starts) })) };
};

// Issues filed per bucket, counted for each source that filed them (#3246).
const filedSeries = (filed, starts) => {
  const sources = [...new Set(filed.map(({ source }) => source))].sort();
  const counts = sources.map(() => starts.map(() => 0));
  for (const { at, source } of filed) {
    const index = starts.findLastIndex(start => start <= Date.parse(at));
    if (index >= 0) {
      counts[sources.indexOf(source)][index] += 1;
    }
  }
  return sources.map((source, index) => ({ source, totals: counts[index] }));
};

const filedLabel = (zoom, bySource, starts) => {
  const points = starts.flatMap((start, index) =>
    bySource.flatMap(({ source, totals }) => (totals[index] === 0 ? [] : [`${localTime(start)} ${source} ${totals[index]}`])),
  );
  return `filed per ${zoom}: ${points.length > 0 ? points.join(', ') : 'none'}`;
};

const colour = (index, count) => `hsl(${Math.round((360 * index) / Math.max(1, count))} 60% 55%)`;

const charts = (events, pulls, filed, zoom, now) => {
  const { starts, metrics } = series(events, zoom, now);
  const buttons = ORDER.map(name => `<button type="button" data-zoom="${name}"${name === zoom ? ' aria-pressed="true"' : ''}>${name}</button>`).join('');
  const figure = ({ name, totals }) =>
    `<figure data-metric="${name}"><figcaption>${name}</figcaption><div class="plot"><canvas role="img" aria-label="${escapeHtml(label(name, zoom, totals, starts))}"></canvas></div></figure>`;
  const filedFigure = `<figure data-chart="filed"><figcaption>filed</figcaption><div class="plot"><canvas role="img" aria-label="${escapeHtml(filedLabel(zoom, filedSeries(filed ?? [], starts), starts))}"></canvas></div></figure>`;
  return `<div class="zoom">${buttons}</div>${queueFigure(pulls, zoom, starts, now, localTime)}${metrics.map(figure).join('')}${filedFigure}`;
};

const onScreen = [];

const bar = (Chart, canvas, labels, datasets, stacked, starts, axis) =>
  new Chart(canvas, {
    type: 'bar',
    data: { labels, datasets },
    options: {
      animation: false,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: stacked, position: 'bottom', labels: { color: axis.ticks.color, boxWidth: 8 } },
        tooltip: { callbacks: { title: ([item]) => localTime(starts[item.dataIndex]) } },
      },
      scales: {
        x: { ...axis, stacked, ticks: { ...axis.ticks, autoSkip: true, maxRotation: 0 } },
        y: { ...axis, stacked, beginAtZero: true },
      },
    },
  });

// Draws the queue, each metric's bars, and the filed chart stacked by source, in `view`, replacing the ones drawn before.
const drawCharts = async (view, { events, queue: pulls, filed }, zoom, now) => {
  const Chart = await chartJs();
  for (const chart of onScreen.splice(0)) {
    chart.destroy();
  }
  const { starts, metrics } = series(events, zoom, now);
  const labels = starts.map(TICKS[zoom]);
  const style = getComputedStyle(view);
  const muted = style.getPropertyValue('--muted') || 'gray';
  const rule = style.getPropertyValue('--rule') || 'gray';
  const axis = { ticks: { color: muted }, grid: { color: rule } };
  const scales = { x: { ...axis, ticks: { ...axis.ticks, autoSkip: true, maxRotation: 0 } }, y: { ...axis, beginAtZero: true } };
  const tooltip = { callbacks: { title: ([item]) => localTime(starts[item.dataIndex]) } };
  const queueCanvas = view.querySelector('figure[data-metric="queue"] canvas');
  if (queueCanvas) {
    onScreen.push(queueChart(Chart, queueCanvas, { pulls, starts, now, labels, style, scales, tooltip }));
  }
  for (const { name, totals } of metrics) {
    const canvas = view.querySelector(`figure[data-metric="${name}"] canvas`);
    if (canvas) {
      onScreen.push(bar(Chart, canvas, labels, [{ label: name, data: totals, backgroundColor: muted }], false, starts, axis));
    }
  }
  const canvas = view.querySelector('figure[data-chart="filed"] canvas');
  if (canvas) {
    const bySource = filedSeries(filed ?? [], starts);
    const datasets = bySource.map(({ source, totals }, index) => ({ label: source, data: totals, backgroundColor: colour(index, bySource.length) }));
    onScreen.push(bar(Chart, canvas, labels, datasets, true, starts, axis));
  }
};

export const analyticsView = ({ throughput, events, queue, filed, bugs, tokens }, zoom = 'hour', now = Date.now()) =>
  `<section class="card"><h2>throughput</h2>${charts(events, queue, filed, zoom, now)}${throughputTable(throughput)}</section><section class="card"><h2>bugs</h2>${bugsTable(bugs)}</section>${tokensCard(tokens)}`;

// The cards' shape until the first read answers, which can take many seconds, so the tab never reads as broken (#3326).
const bone = kind => `<div class="bone ${kind}"></div>`;
const SKELETON = `<div class="skeleton" aria-busy="true" aria-label="loading"><section class="card"><h2>throughput</h2>${bone('zoom')}${['queue', ...METRICS].map(() => bone('chart')).join('')}${bone('table')}</section><section class="card"><h2>tokens</h2>${bone('table')}</section></div>`;

// The throughput beside the machines' diagrams and counts, which left the trains tab (#3238). The numbers move only
// when something merges, so a slow poll is enough; a zoom redraws from the last read, and the machines follow the
// loop's one stream (#2701).
export const mountAnalytics = (view, { pollMs = 60_000 } = {}) => {
  let throughput = SKELETON;
  let machines = '';
  let drawn;
  let body;
  let zoom = 'hour';
  let now = Date.now();
  const show = () => {
    const html = throughput + machines;
    if (html !== drawn) {
      view.innerHTML = html;
      drawn = html;
      if (body) {
        drawCharts(view, body, zoom, now).catch(() => undefined);
      }
    }
  };
  const zoomTo = name => {
    if (ZOOMS[name] && name !== zoom) {
      zoom = name;
      if (body) {
        now = Date.now();
        throughput = analyticsView(body, zoom, now);
        show();
      }
    }
  };
  view.addEventListener('click', event => zoomTo(event.target.closest?.('button[data-zoom]')?.dataset.zoom));
  view.addEventListener(
    'wheel',
    event => {
      if (event.target.closest?.('figure:is([data-metric], [data-chart])')) {
        event.preventDefault();
        zoomTo(ORDER[ORDER.indexOf(zoom) + (event.deltaY > 0 ? 1 : -1)]);
      }
    },
    { passive: false },
  );
  const load = async () => {
    const answer = await fetch('/api/analytics');
    const read = await answer.json();
    if (!answer.ok) {
      throw new Error(read.error ?? `the analytics view answered ${answer.status}`);
    }
    body = read;
    now = Date.now();
    throughput = analyticsView(body, zoom, now);
  };
  show();
  const poll = () =>
    load()
      .catch(error => {
        throughput = `<p class="empty">${escapeHtml(error.message)}</p>`;
      })
      .then(show)
      .finally(() => setTimeout(poll, pollMs));
  let streamed = false;
  let latest;
  const drawMachines = system => {
    latest = system;
    machines = machinesView(system, () => drawMachines(latest));
    show();
  };
  poll();
  // The stream may have drawn something newer while the first read was out.
  readSystem()
    .then(system => streamed || drawMachines(system))
    .catch(() => undefined);
  followSystem(system => {
    streamed = true;
    drawMachines(system);
  });
};
