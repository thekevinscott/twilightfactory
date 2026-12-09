// The mod's spin and fade, from its own module so the two can't drift (#2155).
export { FADE_MS, fadeColor, HOLD_MS, SPIN_MS, spinFrame } from '../mod/hooks/fade.ts';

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
