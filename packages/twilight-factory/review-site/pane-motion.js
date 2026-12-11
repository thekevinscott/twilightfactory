// The mod's spin and fade, from its own module so the two can't drift (#2155).
import { FADE_MS as DEFAULT_FADE_MS, HOLD_MS as DEFAULT_HOLD_MS, envMs, fadeColor as color, SPIN_MS, spinFrame } from '../mod/hooks/fade.ts';

export { SPIN_MS, spinFrame } from '../mod/hooks/fade.ts';

// The review server's TF_FADE_HOLD_MS and TF_FADE_MS, as the mod reads them (#3051).
// biome-ignore lint/correctness/noUndeclaredVariables: the review server's Vite config defines it.
const fade = __TF_FADE__;
const hold = envMs(fade.hold, DEFAULT_HOLD_MS);
const duration = Number(fade.duration) || DEFAULT_FADE_MS;
export const fadeGone = (start, now) => now - start >= hold + duration;
export const fadeColor = (start, now) => color(start, now, hold, duration);

export const spinDots = (root, now) => {
  for (const dot of root.querySelectorAll('[data-spin]')) {
    dot.textContent = spinFrame(now);
  }
};

// Runs `tick` every spin frame while the pane has something moving, and stops it when nothing does.
export const ticker = tick => {
  let id;
  return moving => {
    if (moving && id === undefined) {
      id = setInterval(tick, SPIN_MS);
    } else if (!moving && id !== undefined) {
      clearInterval(id);
      id = undefined;
    }
  };
};

// A failed read counts as fixed, as the mod's does. An issue still open, such as one iceboxed, isn't closed at all (#2248).
const closedStatus = async number => {
  const answer = await fetch(`/api/issue?number=${number}`).catch(() => undefined);
  const body = answer?.ok ? await answer.json().catch(() => undefined) : undefined;
  if (body?.state === 'open') {
    return;
  }
  return body?.stateReason === 'not_planned' ? 'CLOSED' : 'MERGED';
};

const numbers = issues => issues.flatMap(issue => [issue.number, ...(issue.subIssues ?? []).map(({ number }) => number)]);

// The issues that closed since the last read and aren't fading yet, each as a closed row that starts fading now. One
// that moved under an epic is still listed (#2248).
export const closedSince = async (previous, current, fading) => {
  const still = new Set(numbers(current));
  const known = new Set(fading.map(({ issue }) => issue.number));
  const left = previous.filter(({ number }) => !(still.has(number) || known.has(number)));
  const statuses = await Promise.all(left.map(({ number }) => closedStatus(number)));
  const start = Date.now();
  return left.map(({ atWork: _, ...issue }, i) => statuses[i] && { issue: { ...issue, state: 'closed', status: statuses[i] }, start }).filter(Boolean);
};

// One read of tf's snapshot, its body and the rows that closed since the last. A failed read keeps the last issues under
// its error, which the error rows show as the mod's show its own failed reads (#2152), and has no body.
export const readPane = async (snapshot, fading) => {
  const answer = await fetch('/api/pane').catch(() => undefined);
  const body = answer ? await answer.json().catch(() => undefined) : undefined;
  const state = body?.state;
  if (!(answer?.ok && state && !state.error)) {
    const error = state?.error ?? body?.error ?? "tf isn't running";
    return { snapshot: { issues: snapshot.issues, error, failureDetail: error }, closed: [] };
  }
  const closed = await closedSince(snapshot.error ? [] : (snapshot.issues ?? []), state.issues ?? [], fading);
  return { snapshot: state, closed, body };
};
