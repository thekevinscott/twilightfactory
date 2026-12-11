// tf's countdown clock (#2944) in a terminal (#2952): the review site's ring as a circle that empties in quarters. The
// review site's clock imports this module too, so it may import no part of Claude Code's engine (#2124).
const CLOCK_FACES = ['○', '◔', '◑', '◕', '●'];

export interface Countdown {
  ends: string;
  totalMs: number;
}

export const timeLeft = (ms: number) => {
  const minutes = Math.ceil(Math.max(0, ms) / 60_000);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.ceil(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.ceil(hours / 24)}d`;
};

export const shareLeft = ({ ends, totalMs }: Countdown, now: number) => {
  const ms = Math.max(0, Date.parse(ends) - now);
  return totalMs > 0 ? Math.min(1, ms / totalMs) : 0;
};

export const terminalCountdown = (left: Countdown, now = Date.now()) =>
  `${CLOCK_FACES[Math.round(shareLeft(left, now) * (CLOCK_FACES.length - 1))]} ${timeLeft(Date.parse(left.ends) - now)}`;
