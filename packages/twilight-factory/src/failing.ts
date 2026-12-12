import type { Run } from 'twilight-gh';
import { localDay } from './local-day.js';

export interface Spell {
  from: string;
  // Null while main still fails.
  to: string | null;
  minutes: number;
}

// Days run midnight to midnight in local time, as the merges' days do (#3206).
const midnight = (day: string) => new Date(`${day}T00:00:00`).getTime();

const nextMidnight = (at: number) => {
  const date = new Date(at);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
};

// The instant a local day starts, as GitHub's run filter takes it.
export const dayStart = (day: string) => new Date(midnight(day)).toISOString().replace(/\.\d{3}Z$/, 'Z');

const finished = (run: Run) => run.updatedAt ?? run.createdAt;

// Main fails from its first failed run to the next passing one (#3218). `runs` are oldest first, as mainVerdicts gives them.
export const failingSpells = (runs: Run[], day: string, now = Date.now()): Spell[] => {
  const start = midnight(day);
  const spells: Spell[] = [];
  let from: string | undefined;
  const close = (to: string | null) => {
    if (from !== undefined) {
      spells.push({ from, to, minutes: Math.round(((to === null ? now : Date.parse(to)) - Date.parse(from)) / 60_000) });
    }
    from = undefined;
  };
  for (const run of runs) {
    if (run.conclusion === 'success') {
      close(finished(run));
    } else {
      from ??= finished(run);
    }
  }
  close(null);
  return spells.filter(spell => spell.to === null || Date.parse(spell.to) > start);
};

// Each day's minutes of failing, a spell split at local midnight.
export const failingByDay = (spells: Spell[], day: string, now = Date.now()) => {
  const start = midnight(day);
  const minutes = new Map<string, number>();
  for (const spell of spells) {
    const end = spell.to === null ? now : Date.parse(spell.to);
    for (let at = Math.max(Date.parse(spell.from), start); at < end; ) {
      const until = Math.min(end, nextMidnight(at));
      const date = localDay(at);
      minutes.set(date, (minutes.get(date) ?? 0) + (until - at) / 60_000);
      at = until;
    }
  }
  return new Map([...minutes].map(([date, total]) => [date, Math.round(total)]));
};
