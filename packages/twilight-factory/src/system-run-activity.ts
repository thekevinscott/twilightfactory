import * as gh from 'twilight-gh';

const minutes = (ms: number) => {
  const whole = Math.max(0, Math.floor(ms / 60_000));
  return whole < 60 ? `${whole}m` : `${Math.floor(whole / 60)}h${String(whole % 60).padStart(2, '0')}m`;
};

const specs = (progress: gh.TestsProgress) => {
  const count = `running specs, ${progress.done} of ${progress.total}`;
  return progress.failed.length > 0 ? `${count}, ${progress.failed.length} failed` : count;
};

// The step names are train-tests.yml's; any other step before them is setup.
const stepDoing = (step: string, progress: gh.TestsProgress | undefined) => {
  if (step === 'Specs') {
    return progress ? specs(progress) : 'running specs';
  }
  if (step === 'Timing budgets' || step === 'Spec prose') {
    return `running ${step.toLowerCase()}`;
  }
  return step.startsWith('Post ') || step === 'Complete job' ? 'finishing' : 'setting up';
};

// How long it has run, and when it should end against recent green train runs (#2725), drawn as the clock (#2952).
const timing = (run: gh.Run, typicalMs: number | undefined, now: number): { elapsed: string[]; due?: { ends: string; totalMs: number } } => {
  const started = Date.parse(run.startedAt ?? run.createdAt);
  if (Number.isNaN(started)) {
    return { elapsed: [] };
  }
  const elapsed = [minutes(now - started)];
  return typicalMs ? { elapsed, due: { ends: new Date(started + typicalMs).toISOString(), totalMs: typicalMs } } : { elapsed };
};

// From gh's train watch, so the tab sends no read of its own (#2595).
const doing = (run: gh.Run, activity: gh.TrainRun | undefined) => {
  const { jobs = [], progress, typicalMs } = activity ?? {};
  const job = jobs.find(({ status }) => status === 'in_progress');
  const step = job?.steps.find(({ status }) => status === 'in_progress')?.name;
  let now = 'running';
  if (gh.waitingForRunner(run) || (!job && jobs.some(({ status }) => gh.waitingForRunner({ status })))) {
    now = 'waiting for a runner';
  } else if (step) {
    now = stepDoing(step, progress);
  } else if (progress) {
    now = specs(progress);
  }
  const { elapsed, due } = timing(run, typicalMs, Date.now());
  return { doing: [now, ...elapsed].join(', '), runUrl: job?.url || run.url, ...(due ? { due } : {}) };
};

const failures = (activity: gh.TrainRun | undefined) => {
  const { failed = [], messages = {} } = activity?.progress ?? {};
  return failed.length > 0 ? { failures: failed.map(name => ({ name, message: messages[name] ?? '' })) } : {};
};

// A running train run's step, job and failures, else the run that ended, when there is one.
export const runActivity = (
  found: gh.Run | null,
  run: 'none' | 'running' | 'passed' | 'failed' | 'cancelled',
  trainRun: (runId: number) => gh.TrainRun | undefined,
) => {
  if (!found) {
    return {};
  }
  return run === 'running' ? { ...doing(found, trainRun(found.id)), ...failures(trainRun(found.id)) } : { runUrl: found.url };
};
