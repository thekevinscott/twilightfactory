import * as gh from 'twilight-gh';
import type { SystemDeparture } from './system-view.js';

// When a train lane's run should end (#2952). A failed train stops early, so only the newest passed train's run says how long one takes.
export const runBudget = (finished: gh.FinishedTrainRun[] | undefined) => {
  const passed = finished?.find(({ conclusion }) => conclusion === 'success');
  const seconds = passed ? gh.duration(passed) : null;
  return seconds ? seconds * 1000 : undefined;
};

export const runDue = (found: gh.Run | null, run: string, budget: number | undefined): { due?: SystemDeparture } => {
  const started = found && run === 'running' ? Date.parse(found.startedAt ?? found.createdAt) : Number.NaN;
  return budget && Number.isFinite(started) ? { due: { ends: new Date(started + budget).toISOString(), totalMs: budget } } : {};
};
