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
