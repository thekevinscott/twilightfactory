import { localDay } from './local-day.js';
import type { Day, Failure, Merge, Train } from './throughput.js';

const median = (values: number[]) => {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2);
};

// Minutes from each merged issue's opening, by its number, to its landing (#3210).
export const withLeads = (merges: Merge[], opened: Record<string, string>) => {
  for (const merge of merges) {
    const at = merge.issue === null ? Number.NaN : Date.parse(opened[merge.issue] ?? '');
    merge.leadMinutes = Number.isNaN(at) ? null : Math.round((Date.parse(merge.at) - at) / 60_000);
  }
};

export const byDay = (merges: Merge[], trains: Train[], failures: Failure[], before: string): Day[] => {
  let previous = before ? Date.parse(before) : undefined;
  const days = new Map<string, Day & { gaps: number[]; leads: number[] }>();
  const dayOf = (at: string) => {
    const day = localDay(at);
    const entry = days.get(day) ?? {
      day,
      merges: 0,
      issues: 0,
      lines: 0,
      medianGapMinutes: null,
      medianLeadMinutes: null,
      trains: 0,
      failed: 0,
      splits: 0,
      passRate: null,
      gaps: [],
      leads: [],
    };
    days.set(day, entry);
    return entry;
  };
  for (const merge of merges) {
    const entry = dayOf(merge.at);
    entry.merges += 1;
    entry.issues += merge.issue ? 1 : 0;
    entry.lines += merge.lines;
    if (merge.leadMinutes !== null) {
      entry.leads.push(merge.leadMinutes);
    }
    const at = Date.parse(merge.at);
    if (previous !== undefined) {
      entry.gaps.push((at - previous) / 60_000);
    }
    previous = at;
  }
  for (const train of trains) {
    dayOf(train.at).trains += 1;
  }
  for (const failure of failures) {
    const entry = dayOf(failure.at);
    entry.failed += 1;
    entry.splits += failure.splits.length;
  }
  return [...days.values()]
    .toSorted((a, b) => a.day.localeCompare(b.day))
    .map(
      ({ gaps, leads, ...day }): Day =>
        Object.assign(day, {
          medianGapMinutes: median(gaps),
          medianLeadMinutes: median(leads),
          passRate: day.trains + day.failed > 0 ? Math.round((100 * day.trains) / (day.trains + day.failed)) / 100 : null,
        }),
    );
};
