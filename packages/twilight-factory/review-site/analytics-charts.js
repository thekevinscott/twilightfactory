import { escapeHtml } from '/html.js';

// Chart.js is large, so it loads with the first chart rather than with the page.
let loaded;
const chartJs = () => {
  loaded ??= import('chart.js/auto').then(({ default: Chart }) => Chart);
  return loaded;
};

const HOUR_MS = 3_600_000;

// A day still under way counts only its hours so far, so today reads at its pace, not as a drop (#3207).
const pace = (day, now) => {
  const hours = Math.min(24, Math.max(1 / 60, (now - Date.parse(`${day.day}T00:00:00Z`)) / HOUR_MS));
  return Number((day.merges / hours).toFixed(2));
};

const CHARTS = [
  {
    name: 'activity',
    title: 'merges and issues per day',
    type: 'bar',
    series: [
      { label: 'merges', value: day => day.merges },
      { label: 'issues', value: day => day.issues },
    ],
  },
  { name: 'lines', title: 'lines changed per day', type: 'bar', series: [{ value: day => day.lines }] },
  { name: 'gap', title: 'median minutes between merges per day', type: 'line', series: [{ value: day => day.medianGapMinutes }] },
  { name: 'pace', title: 'merges per hour', type: 'line', series: [{ value: pace }] },
];

const COLORS = ['rgb(255, 181, 71)', 'rgb(164, 147, 255)'];

// The canvas names the points it plots, for a reader without the picture.
const point = (chart, day, now) => {
  const values = chart.series.map(({ label: name, value }) => [name, value(day, now) ?? '-'].filter(part => part !== undefined).join(' '));
  return [day.day.slice(5), ...values].join(' ');
};

const label = (chart, days, now) => `${chart.title}: ${days.map(day => point(chart, day, now)).join(', ')}`;

export const chartsHtml = (days, now = Date.now()) =>
  `<div class="charts">${CHARTS.map(
    chart =>
      `<figure data-chart="${chart.name}"><figcaption>${chart.title}</figcaption><div class="plot"><canvas role="img" aria-label="${escapeHtml(label(chart, days, now))}"></canvas></div></figure>`,
  ).join('')}</div>`;

const drawn = [];

// Draws each chart in `view` from `days`, oldest first, replacing the ones drawn before.
export const drawCharts = async (view, days, now = Date.now()) => {
  const Chart = await chartJs();
  for (const chart of drawn.splice(0)) {
    chart.destroy();
  }
  const muted = getComputedStyle(view).getPropertyValue('--muted') || 'gray';
  const rule = getComputedStyle(view).getPropertyValue('--rule') || 'gray';
  for (const chart of CHARTS) {
    const canvas = view.querySelector(`figure[data-chart="${chart.name}"] canvas`);
    if (!canvas) {
      continue;
    }
    const datasets = chart.series.map(({ label: name, value }, index) => ({
      label: name ?? chart.title,
      data: days.map(day => value(day, now)),
      backgroundColor: COLORS[index],
      borderColor: COLORS[index],
      spanGaps: true,
    }));
    const axis = { ticks: { color: muted }, grid: { color: rule } };
    drawn.push(
      new Chart(canvas, {
        type: chart.type,
        data: { labels: days.map(day => day.day.slice(5)), datasets },
        options: {
          animation: false,
          maintainAspectRatio: false,
          plugins: { legend: { display: datasets.length > 1, labels: { color: muted } } },
          scales: { x: axis, y: { ...axis, beginAtZero: true } },
        },
      }),
    );
  }
};
