import { escapeHtml } from '/html.js';

// tf's one countdown clock (#2944): a small ring that empties as the time until `ends` runs out of `totalMs`. The
// markup holds only the deadline, so a redraw sees no change while it ticks; `tickCountdowns` fills in the rest.
export const countdown = ({ ends, totalMs, label }) =>
  `<span class="countdown" role="img" data-ends="${escapeHtml(ends)}" data-total="${Number(totalMs)}" data-label="${escapeHtml(label)}">` +
  '<svg viewBox="0 0 20 20" aria-hidden="true"><circle class="face" cx="10" cy="10" r="8" />' +
  '<circle class="left" cx="10" cy="10" r="8" pathLength="100" /></svg></span>';

const minutes = ms => `${Math.ceil(ms / 60_000)}m`;

export const tickCountdowns = (root, now = Date.now()) => {
  for (const clock of root.querySelectorAll('.countdown')) {
    const ms = Math.max(0, Date.parse(clock.dataset.ends) - now);
    const total = Number(clock.dataset.total);
    clock.style.setProperty('--left', total > 0 ? Math.min(1, ms / total).toFixed(3) : '0');
    const said = `${clock.dataset.label} ${minutes(ms)}`;
    clock.setAttribute('aria-label', said);
    clock.setAttribute('title', said);
  }
};

const TICK_MS = 1000;

// Ticks every clock under `root` now and each second after.
export const runCountdowns = root => {
  tickCountdowns(root);
  return setInterval(() => tickCountdowns(root), TICK_MS);
};
