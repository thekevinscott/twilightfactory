import { escapeHtml } from '/html.js';

// The queue at each bucket's end, or now in the last, with the pull requests opened and landed in it (#3245).
const queueSeries = (pulls, starts, now) => {
  const ends = starts.map((_, index) => starts[index + 1] ?? now);
  const times = (pulls ?? []).map(({ openedAt, closedAt, mergedAt }) => ({
    opened: Date.parse(openedAt),
    closed: closedAt === null ? Number.POSITIVE_INFINITY : Date.parse(closedAt),
    landed: mergedAt === null ? null : Date.parse(mergedAt),
  }));
  const within = (at, index) => at !== null && at >= starts[index] && at < ends[index];
  return {
    open: ends.map(end => times.filter(({ opened, closed }) => opened <= end && closed > end).length),
    opened: starts.map((_, index) => times.filter(({ opened }) => within(opened, index)).length),
    landed: starts.map((_, index) => times.filter(({ landed }) => within(landed, index)).length),
  };
};

const QUEUE = ['open', 'opened', 'landed'];

const queueLabel = (zoom, queue, starts, localTime) => {
  const counts = index => QUEUE.map(kind => [kind, queue[kind][index]].join(' ')).join(' ');
  const points = starts.flatMap((start, index) => (QUEUE.every(kind => queue[kind][index] === 0) ? [] : [`${localTime(start)} ${counts(index)}`]));
  return `queue per ${zoom}: ${points.length > 0 ? points.join('; ') : 'none'}`;
};

export const queueFigure = (pulls, zoom, starts, now, localTime) =>
  `<figure data-metric="queue"><figcaption>open pull requests, opened and landed</figcaption><div class="plot"><canvas role="img" aria-label="${escapeHtml(queueLabel(zoom, queueSeries(pulls, starts, now), starts, localTime))}"></canvas></div></figure>`;

export const queueChart = (Chart, canvas, { pulls, starts, now, labels, style, scales, tooltip }) => {
  const queue = queueSeries(pulls, starts, now);
  const muted = style.getPropertyValue('--muted') || 'gray';
  const ink = style.getPropertyValue('--ink') || 'black';
  const landed = style.getPropertyValue('--claude') || ink;
  return new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { type: 'line', label: 'open', data: queue.open, borderColor: ink, backgroundColor: ink, pointRadius: 0, stepped: 'after' },
        { label: 'opened', data: queue.opened, backgroundColor: muted },
        { label: 'landed', data: queue.landed, backgroundColor: landed },
      ],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      plugins: { legend: { display: true, labels: { color: muted } }, tooltip },
      scales,
    },
  });
};
