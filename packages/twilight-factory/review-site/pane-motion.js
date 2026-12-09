// As mod/hooks/fade.ts: a dot spins two ticks a frame, and a closed row holds purple, then fades toward gray and goes.
const SPIN = ['◐', '◓', '◑', '◒'];
export const SPIN_MS = 200;
export const HOLD_MS = 2500;
export const FADE_MS = 4000;
const MERGED = [0xa3, 0x71, 0xf7];
const GONE = [0x30, 0x30, 0x30];

const hex = opacity =>
  `#${MERGED.map((full, i) =>
    Math.round(GONE[i] + (full - GONE[i]) * opacity)
      .toString(16)
      .padStart(2, '0'),
  ).join('')}`;

export const fadeColor = (start, now) => hex(Math.min(1, Math.max(0, 1 - (now - start - HOLD_MS) / FADE_MS)));

export const spinFrame = now => SPIN[Math.floor(now / SPIN_MS) % SPIN.length];

// A failed read counts as fixed, as the mod's does.
const closedStatus = async number => {
  const answer = await fetch(`/api/issue?number=${number}`).catch(() => undefined);
  const body = answer?.ok ? await answer.json().catch(() => undefined) : undefined;
  return body?.stateReason === 'not_planned' ? 'CLOSED' : 'MERGED';
};

// The issues that left the list since the last read and aren't fading yet, each as a closed row that starts fading now.
export const closedSince = async (previous, current, fading) => {
  const still = new Set(current.map(({ number }) => number));
  const known = new Set(fading.map(({ issue }) => issue.number));
  const left = previous.filter(({ number }) => !(still.has(number) || known.has(number)));
  const statuses = await Promise.all(left.map(({ number }) => closedStatus(number)));
  const start = Date.now();
  return left.map(({ atWork: _, ...issue }, i) => ({ issue: { ...issue, state: 'closed', status: statuses[i] }, start }));
};

// One read of tf's snapshot and the rows that closed since the last. A failed read keeps the last issues under its error.
export const readPane = async (snapshot, fading) => {
  const answer = await fetch('/api/pane').catch(() => undefined);
  const body = answer ? await answer.json().catch(() => undefined) : undefined;
  const state = body?.state;
  if (!(answer?.ok && state && !state.error)) {
    return { snapshot: { issues: snapshot.issues, error: state?.error ?? body?.error ?? "tf isn't running" }, closed: [] };
  }
  const closed = await closedSince(snapshot.error ? [] : (snapshot.issues ?? []), state.issues ?? [], fading);
  return { snapshot: state, closed };
};
