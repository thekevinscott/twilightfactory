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
