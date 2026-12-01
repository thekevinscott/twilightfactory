import type { IssueStatus } from "twilight-gh";

const MERGED = [0xa3, 0x71, 0xf7];
// The terminal's background is unknown; this gray reads as gone on a dark one.
const GONE = [0x30, 0x30, 0x30];
const TICK_MS = 100;
const FADE_MS = 12_000;

export const fadeColor = (text: string, opacity: number) => {
  const [r, g, b] = MERGED.map((full, i) => Math.round((GONE[i] ?? 0) + (full - (GONE[i] ?? 0)) * opacity));
  return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
};

const numbers = (issues: IssueStatus[]) =>
  new Set(issues.flatMap(issue => [issue.number, ...(issue.subIssues ?? []).map(sub => sub.number)]));

// An issue that leaves the open list stays as a purple row that fades, then goes. The held row stays at full purple.
export const mergedFade = (redraw: () => void, held: () => number | undefined) => {
  const duration = Number(process.env.TF_FADE_MS) || FADE_MS;
  const fading = new Map<number, { issue: IssueStatus; start: number }>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const tick = () => {
    const now = Date.now();
    const hold = held();
    for (const [number, entry] of fading) {
      if (number === hold) {
        entry.start = now;
      } else if (now - entry.start >= duration) {
        fading.delete(number);
      }
    }
    if (fading.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
    redraw();
  };

  return {
    track: (previous: IssueStatus[], next: IssueStatus[]) => {
      const still = numbers(next);
      const now = Date.now();
      for (const number of fading.keys()) {
        if (still.has(number)) { fading.delete(number); }
      }
      for (const issue of previous) {
        if (!still.has(issue.number)) { fading.set(issue.number, { issue: { ...issue, state: "closed" }, start: now }); }
      }
      if (fading.size > 0 && timer === undefined) {
        timer = setInterval(tick, TICK_MS);
        timer.unref?.();
      }
    },
    // Oldest first, as the pane lists them, so a fading row keeps its place.
    rows: (pulls: IssueStatus[]) =>
      fading.size === 0 ? pulls : [...pulls, ...[...fading.values()].map(({ issue }) => issue)].sort((a, b) => a.number - b.number),
    opacity: (number: number) => {
      const entry = fading.get(number);
      if (entry === undefined) { return; }
      return number === held() ? 1 : Math.max(0, 1 - (Date.now() - entry.start) / duration);
    },
  };
};
