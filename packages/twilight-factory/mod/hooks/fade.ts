// The pane's fade for a merged issue.

// As tf's merged-fade.ts: purple, held, then faded toward a gray that reads as gone on a dark terminal.
const MERGED = [0xa3, 0x71, 0xf7];
const GONE = [0x30, 0x30, 0x30];
export const TICK_MS = 100;
export const HOLD_MS = 2500;
export const FADE_MS = 4000;

export const envMs = (value: string | undefined, fallback: number) => {
  const ms = Number(value);
  return value === undefined || value === '' || !Number.isFinite(ms) || ms < 0 ? fallback : ms;
};

export const hex = (opacity: number) =>
  `#${MERGED.map((full, i) =>
    Math.round((GONE[i] ?? 0) + (full - (GONE[i] ?? 0)) * opacity)
      .toString(16)
      .padStart(2, '0'),
  ).join('')}`;

// The dot on a row whose agent is at work spins on the fade's clock, two ticks a frame.
export const SPIN = ['◐', '◓', '◑', '◒'];
export const SPIN_MS = 2 * TICK_MS;
export const spinFrame = (now: number, pinned: number | undefined) => SPIN[(pinned ?? Math.floor(now / SPIN_MS)) % SPIN.length] ?? '◐';
