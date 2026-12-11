import * as gh from 'twilight-gh';
import type { SystemDeparture } from './system-view.js';

// A train lane's run on the system tab: what it is doing now, and when it should end.

const elapsed = (since: string | undefined, now: number) => {
  const minutes = since ? Math.max(0, Math.floor((now - Date.parse(since)) / 60_000)) : Number.NaN;
  if (Number.isNaN(minutes)) {
    return '';
  }
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

// The step names are train-tests.yml's; any other step before them is setup.
const stepDoing = (step: string, progress: gh.TestsProgress | undefined) => {
  if (step === 'Specs') {
    return progress ? `running specs, ${progress.done} of ${progress.total}` : 'running specs';
  }
  if (step === 'Timing budgets' || step === 'Spec prose') {
    return `running ${step.toLowerCase()}`;
  }
  return step.startsWith('Post ') || step === 'Complete job' ? 'finishing' : 'setting up';
};

// From gh's train watch, so the tab sends no read of its own (#2595).
const doing = (run: gh.Run, activity: gh.TrainRun | undefined): { doing: string; runUrl: string } => {
  const { jobs = [], progress } = activity ?? {};
  const job = jobs.find(({ status }) => status === 'in_progress');
  const step = job?.steps.find(({ status }) => status === 'in_progress')?.name;
  let now = 'running';
  if (gh.waitingForRunner(run) || (!job && jobs.some(({ status }) => gh.waitingForRunner({ status })))) {
    now = 'waiting for a runner';
  } else if (step) {
    now = stepDoing(step, progress);
  } else if (progress) {
    now = `running specs, ${progress.done} of ${progress.total}`;
  }
  const since = elapsed(run.startedAt ?? run.createdAt, Date.now());
  return { doing: since ? `${now}, ${since}` : now, runUrl: job?.url || run.url };
};

// A running run's step and its job, else the run that ended, when there is one.
export const runActivity = (found: gh.Run | null, run: string, trainRun: (runId: number) => gh.TrainRun | undefined) => {
  if (!found) {
    return {};
  }
  return run === 'running' ? doing(found, trainRun(found.id)) : { runUrl: found.url };
};

// A failed train stops early, so only the newest passed train's run says how long one takes.
export const runBudget = (finished: gh.FinishedTrainRun[] | undefined) => {
  const passed = finished?.find(({ conclusion }) => conclusion === 'success');
  const seconds = passed ? gh.duration(passed) : null;
  return seconds ? seconds * 1000 : undefined;
};

export const runDue = (found: gh.Run | null, run: string, budget: number | undefined): { due?: SystemDeparture } => {
  const started = found && run === 'running' ? Date.parse(found.startedAt ?? found.createdAt) : Number.NaN;
  return budget && Number.isFinite(started) ? { due: { ends: new Date(started + budget).toISOString(), totalMs: budget } } : {};
};
