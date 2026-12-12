import * as gh from 'twilight-gh';
import { NEXT_AFTER_MS } from 'twilight-train-machine';
import type { LaneRead } from './system-machines.js';
import { git } from './train-refs.js';

// What the system tab shows of a wait: a known one counts down (#2944), one with no known end shows its place (#3256).

export interface SystemDeparture {
  ends: string;
  totalMs: number;
}

export interface SystemPlace {
  at: number;
  of: number;
}

// A waiting run's time left can't be known, so each train waiting for a runner gets its place in line instead (#3256).
export const placeInLine = (lanes: { number: number; place?: SystemPlace }[], ran: Pick<LaneRead, 'open' | 'found'>[]) => {
  const waiting = ran
    .flatMap(({ open, found }) => (found && gh.waitingForRunner(found) ? [{ number: open.number, since: Date.parse(found.createdAt) }] : []))
    .toSorted((a, b) => (a.since || 0) - (b.since || 0) || a.number - b.number);
  for (const [index, { number }] of waiting.entries()) {
    const lane = lanes.find(each => each.number === number);
    if (lane) {
      lane.place = { at: index + 1, of: waiting.length };
    }
  }
};

// While the train tests, the next one leaves once a pull request waiting for it has waited NEXT_AFTER_MS since its
// head was committed, as the train machine counts it (#2217, #2618).
export const departure = async (cwd: string, testing: boolean, heads: string[]): Promise<SystemDeparture | undefined> => {
  if (!testing) {
    return undefined;
  }
  const committed = await Promise.all(heads.map(sha => git(cwd, 'log', '-1', '--format=%ct', sha).then(Number, () => Number.NaN)));
  const first = Math.min(...committed.filter(Number.isFinite));
  return Number.isFinite(first) ? { ends: new Date(first * 1000 + NEXT_AFTER_MS).toISOString(), totalMs: NEXT_AFTER_MS } : undefined;
};
