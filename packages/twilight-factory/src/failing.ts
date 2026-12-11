import type { Run } from 'twilight-gh';

export interface Spell {
  from: string;
  // Null while main still fails.
  to: string | null;
  minutes: number;
}

const DAY_MS = 86_400_000;

const finished = (run: Run) => run.updatedAt ?? run.createdAt;

// Main fails from its first failed run to the next passing one (#3218). `runs` are oldest first, as mainVerdicts gives them.
export const failingSpells = (runs: Run[], day: string, now = Date.now()): Spell[] => {
  const start = Date.parse(`${day}T00:00:00Z`);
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

// Each day's minutes of failing, a spell split at midnight.
export const failingByDay = (spells: Spell[], day: string, now = Date.now()) => {
  const start = Date.parse(`${day}T00:00:00Z`);
  const minutes = new Map<string, number>();
  for (const spell of spells) {
    const end = spell.to === null ? now : Date.parse(spell.to);
    for (let at = Math.max(Date.parse(spell.from), start); at < end; ) {
      const midnight = (Math.floor(at / DAY_MS) + 1) * DAY_MS;
      const until = Math.min(end, midnight);
      const date = new Date(at).toISOString().slice(0, 10);
      minutes.set(date, (minutes.get(date) ?? 0) + (until - at) / 60_000);
      at = until;
    }
  }
  return new Map([...minutes].map(([date, total]) => [date, Math.round(total)]));
};
