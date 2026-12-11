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

const chart = (name, value, events, starts) => {
  const sums = starts.map(() => 0);
  for (const event of events) {
    const at = Date.parse(event.at);
    const index = starts.findLastIndex(start => start <= at);
    if (index >= 0) {
      sums[index] += value(event);
    }
  }
  const most = Math.max(1, ...sums);
  const bars = sums
    .map((sum, index) => {
      const height = (100 * sum) / most;
      const title = `${new Date(starts[index]).toLocaleString()}: ${sum}`;
      return `<rect data-start="${starts[index]}" data-value="${sum}" x="${index}" y="${100 - height}" width="0.8" height="${height}"><title>${escapeHtml(title)}</title></rect>`;
    })
    .join('');
  return `<h3>${name} <span class="most">max ${most}</span></h3><svg class="chart" data-metric="${name}" viewBox="0 0 ${starts.length} 100" preserveAspectRatio="none">${bars}</svg>`;
};

// Issues filed per bucket, stacked by who filed them, each source in its own colour (#3246).
const filedChart = (filed, starts) => {
  const sources = [...new Set(filed.map(({ source }) => source))].sort();
  const colour = source => `hsl(${Math.round((360 * sources.indexOf(source)) / Math.max(1, sources.length))} 60% 55%)`;
  const sums = starts.map(() => new Map());
  for (const { at, source } of filed) {
    const index = starts.findLastIndex(start => start <= Date.parse(at));
    if (index >= 0) {
      sums[index].set(source, (sums[index].get(source) ?? 0) + 1);
    }
  }
  const most = Math.max(1, ...sums.map(counts => [...counts.values()].reduce((total, count) => total + count, 0)));
  const bars = sums
    .flatMap((counts, index) => {
      let top = 100;
      return sources
        .filter(source => counts.has(source))
        .map(source => {
          const count = counts.get(source);
          const height = (100 * count) / most;
          top -= height;
          const title = `${new Date(starts[index]).toLocaleString()}: ${source} ${count}`;
          return `<rect data-start="${starts[index]}" data-source="${escapeHtml(source)}" data-value="${count}" x="${index}" y="${top}" width="0.8" height="${height}" style="fill: ${colour(source)}"><title>${escapeHtml(title)}</title></rect>`;
        });
    })
    .join('');
  const legend = sources.map(source => `<span class="source"><i style="background: ${colour(source)}"></i>${escapeHtml(source)}</span>`).join('');
  return `<h3>filed <span class="most">max ${most}</span></h3><svg class="chart" data-metric="filed" viewBox="0 0 ${starts.length} 100" preserveAspectRatio="none">${bars}</svg><div class="legend">${legend}</div>`;
};

const charts = (events, filed, zoom, now) => {
  const starts = buckets(zoom, now);
  const buttons = ORDER.map(name => `<button type="button" data-zoom="${name}"${name === zoom ? ' aria-pressed="true"' : ''}>${name}</button>`).join('');
  const metrics = METRICS.map(([name, value]) => chart(name, value, events ?? [], starts)).join('');
  return `<div class="zoom">${buttons}</div>${metrics}${filedChart(filed ?? [], starts)}`;
};

export const analyticsView = ({ throughput, events, filed, tokens }, zoom = 'hour', now = Date.now()) =>
  `<section class="card"><h2>throughput</h2>${charts(events, filed, zoom, now)}${throughputTable(throughput)}</section>${tokensCard(tokens)}`;

// The cards' shape until the first read answers, which can take many seconds, so the tab never reads as broken (#3326).
const bone = kind => `<div class="bone ${kind}"></div>`;
const SKELETON = `<div class="skeleton" aria-busy="true" aria-label="loading"><section class="card"><h2>throughput</h2>${bone('zoom')}${METRICS.map(() => bone('chart')).join('')}${bone('table')}</section><section class="card"><h2>tokens</h2>${bone('table')}</section></div>`;

// The numbers move only when something merges, so a slow poll is enough; a zoom redraws from the last read.
export const mountAnalytics = (view, { pollMs = 60_000 } = {}) => {
  let drawn;
  let body;
  let zoom = 'hour';
  const show = html => {
    if (html !== drawn) {
      view.innerHTML = html;
      drawn = html;
    }
  };
  const zoomTo = name => {
    if (ZOOMS[name] && name !== zoom) {
      zoom = name;
      if (body) {
        show(analyticsView(body, zoom));
      }
    }
  };
  view.addEventListener('click', event => zoomTo(event.target.closest?.('button[data-zoom]')?.dataset.zoom));
  view.addEventListener(
    'wheel',
    event => {
      if (event.target.closest?.('svg.chart')) {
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
    show(analyticsView(body, zoom));
  };
  show(SKELETON);
  const poll = () =>
    load()
      .catch(error => show(`<p class="empty">${escapeHtml(error.message)}</p>`))
      .finally(() => setTimeout(poll, pollMs));
  poll();
};
