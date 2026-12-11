import type { Merge } from './throughput.js';
import { localDay } from './local-day.js';

// An issue labeled `bug`, or tf's own `red` one for a failing main, from tf's local copy of the issues (#3211).
export interface BugIssue {
  number: number;
  kind: 'bug' | 'red';
  createdAt: string | null;
}

export interface BugDay {
  day: string;
  bugsFiled: number;
  bugsFixed: number;
  redFiled: number;
  redFixed: number;
}

// Bugs and red issues count apart: filed on the day each was opened, fixed on the day a merge from its issue branch landed.
export const bugDays = (issues: BugIssue[], from: string, merges: Merge[]) => {
  const kinds = new Map(issues.map(({ number, kind }) => [number, kind]));
  const filed = issues.flatMap(({ kind, createdAt }) => {
    const at = createdAt ? new Date(createdAt).toISOString() : '';
    return at >= from ? [[localDay(at), kind === 'red' ? 'redFiled' : 'bugsFiled'] as const] : [];
  });
  const fixed = new Map(
    merges.flatMap(({ issue, at }) => {
      const kind = kinds.get(issue ?? 0);
      return kind ? [[`${localDay(at)} ${issue}`, [localDay(at), kind === 'red' ? 'redFixed' : 'bugsFixed'] as const] as const] : [];
    }),
  );
  const days = new Map<string, BugDay>();
  for (const [day, field] of [...filed, ...fixed.values()]) {
    const entry = days.get(day) ?? { day, bugsFiled: 0, bugsFixed: 0, redFiled: 0, redFixed: 0 };
    entry[field] += 1;
    days.set(day, entry);
  }
  return [...days.values()].toSorted((a, b) => a.day.localeCompare(b.day));
};
