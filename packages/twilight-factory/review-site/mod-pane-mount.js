import { paneView } from '/mod-pane.js';
import { FADE_MS, fadeColor, HOLD_MS, SPIN_MS, spinFrame } from '/pane-motion.js';

// A failed read counts as fixed, as the mod's does.
const closedStatus = async number => {
  const answer = await fetch(`/api/issue?number=${number}`).catch(() => undefined);
  const body = answer?.ok ? await answer.json().catch(() => undefined) : undefined;
  return body?.stateReason === 'not_planned' ? 'CLOSED' : 'MERGED';
};

// Polls tf's pane snapshot into `section`; a click on an epic's disclosure or its closed toggle opens or shuts it, kept
// in this page alone as the pane keeps it in its session. So is a row that just closed, as the mod keeps its fade.
export const mountPane = (section, { pollMs = 3000 } = {}) => {
  const open = new Set();
  const withClosed = new Set();
  let snapshot = { issues: [] };
  let justClosed = [];
  let ticking;
  // The tick moves spinning dots and fading colours in place, so a click never lands on a row redrawn under it.
  const tick = () => {
    const now = Date.now();
    const left = justClosed.filter(({ start }) => now - start < HOLD_MS + FADE_MS);
    if (left.length !== justClosed.length) {
      justClosed = left;
      draw();
      return;
    }
    for (const dot of section.querySelectorAll('[data-spin]')) {
      dot.textContent = spinFrame(now);
    }
    const starts = new Map(justClosed.map(({ issue, start }) => [String(issue.number), start]));
    for (const each of section.querySelectorAll('[data-fade]')) {
      each.style.color = fadeColor(starts.get(each.dataset.fade) ?? now, now);
    }
  };
  const draw = () => {
    section.innerHTML = paneView(snapshot, open, withClosed, justClosed, Date.now());
    const moving = justClosed.length > 0 || section.querySelector('[data-spin]') !== null;
    if (moving && ticking === undefined) {
      ticking = setInterval(tick, SPIN_MS);
    } else if (!moving && ticking !== undefined) {
      clearInterval(ticking);
      ticking = undefined;
    }
  };
  const flip = (set, number) => {
    if (!set.delete(number)) {
      set.add(number);
    }
    draw();
  };
  section.addEventListener('click', event => {
    const epic = event.target.closest('[data-epic]');
    if (epic) {
      flip(open, Number(epic.dataset.epic));
    }
    const toggle = event.target.closest('[data-closed]');
    if (toggle) {
      flip(withClosed, Number(toggle.dataset.closed));
    }
  });
  const trackClosed = async (previous, current) => {
    const still = new Set(current.map(({ number }) => number));
    const known = new Set(justClosed.map(({ issue }) => issue.number));
    const left = previous.filter(({ number }) => !(still.has(number) || known.has(number)));
    const statuses = await Promise.all(left.map(({ number }) => closedStatus(number)));
    const start = Date.now();
    justClosed = [...justClosed, ...left.map(({ atWork: _, ...issue }, i) => ({ issue: { ...issue, state: 'closed', status: statuses[i] }, start }))];
  };
  const load = async () => {
    const answer = await fetch('/api/pane').catch(() => undefined);
    const body = answer ? await answer.json().catch(() => undefined) : undefined;
    const state = body?.state;
    if (answer?.ok && state && !state.error) {
      await trackClosed(snapshot.error ? [] : (snapshot.issues ?? []), state.issues ?? []);
      snapshot = state;
    } else {
      snapshot = { issues: snapshot.issues, error: state?.error ?? body?.error ?? "tf isn't running" };
    }
    draw();
  };
  const poll = () => load().finally(() => setTimeout(poll, pollMs));
  draw();
  poll();
};
