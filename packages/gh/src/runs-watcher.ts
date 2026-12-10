import type { Found, PollContext } from './events.js';
import { defineWatcher } from './events.js';
import { type RunJob, runJobDetails } from './jobs.js';
import { type ApiRun, isLowPriority, PR_WORKFLOW, type Run, toRun, TRAIN_WORKFLOW, WORKFLOW, waitingForRunner } from './runs.js';

// When a CI run last started or ended, as epoch milliseconds, and whether one is going now (#2643).
export interface CiActivity {
  going: boolean;
  last: number | null;
}

// What the repository's 100 newest runs say, each the current value rather than a change (#2652).
export interface RunsValues {
  // Each workflow's newest run on main, by its file name, such as `flaky.yml`.
  'runs.newest': Record<string, Run>;
  // Runs of tests.yml, train-tests.yml and pr-tests.yml.
  'runs.ci': CiActivity;
  // Low-priority runs not yet done with a normal run waiting for a runner behind them, which tf cancels and dispatches
  // again (#2816).
  'runs.yield': LowPriorityRun[];
}

// Only what tf needs to cancel and dispatch it again, so the value changes only when the set of runs does.
export interface LowPriorityRun {
  id: number;
  workflow: string;
}

// One run of any workflow, as tf keeps it in the checkout for dirsql (#2688). `jobs` comes once the run has ended.
export interface ActionsRun {
  id: number;
  workflow: string;
  name: string;
  title: string;
  event: string;
  branch: string;
  sha: string;
  status: string;
  conclusion: string | null;
  attempt: number;
  pullRequests: number[];
  createdAt: string;
  startedAt: string | null;
  updatedAt: string | null;
  url: string;
  jobs?: RunJob[];
}

export const CI_WORKFLOWS = [WORKFLOW, TRAIN_WORKFLOW, PR_WORKFLOW];

type ListedRun = ApiRun & {
  path: string;
  head_branch: string | null;
  name?: string | null;
  event?: string;
  run_attempt?: number;
  pull_requests?: { number: number }[] | null;
};

const fileOf = (run: ListedRun) => run.path.split('/').at(-1) ?? '';

const newest = (runs: ListedRun[]) => {
  const found: Record<string, Run> = {};
  for (const run of runs) {
    const file = fileOf(run);
    if (run.head_branch === 'main' && !(file in found)) {
      found[file] = toRun(run);
    }
  }
  return found;
};

const actionsRun = (run: ListedRun): ActionsRun => ({
  id: run.id,
  workflow: fileOf(run),
  name: run.name ?? '',
  title: run.display_title,
  event: run.event ?? '',
  branch: run.head_branch ?? '',
  sha: run.head_sha,
  status: run.status ?? '',
  conclusion: run.conclusion,
  attempt: run.run_attempt ?? 1,
  pullRequests: (run.pull_requests ?? []).map(({ number }) => number),
  createdAt: run.created_at,
  startedAt: run.run_started_at ?? null,
  updatedAt: run.updated_at ?? null,
  url: run.html_url,
});

// A run that ended over this long ago before tf first saw it gets no jobs read, so a restart doesn't read every one.
const RECENT_MS = 60 * 60 * 1000;
const recent = (run: ActionsRun) => Date.now() - Date.parse(run.updatedAt ?? run.createdAt) < RECENT_MS;

// Seen to end: done now and going at the last read, or done lately when first seen.
const ended = (run: ActionsRun, before: string | undefined) =>
  run.status === 'completed' && (before === undefined ? recent(run) : (JSON.parse(before) as ActionsRun).status !== 'completed');

const ci = (runs: ListedRun[]): CiActivity => {
  const own = runs.filter(run => CI_WORKFLOWS.includes(fileOf(run)));
  const times = own.flatMap(run => [run.created_at, run.run_started_at, run.updated_at].map(at => Date.parse(at ?? '') || 0));
  return { going: own.some(run => run.status !== 'completed'), last: times.length === 0 ? null : Math.max(...times) };
};

const low = (run: ListedRun) => isLowPriority({ displayTitle: run.display_title });

const yieldable = (runs: ListedRun[]) => {
  const waiting = runs.filter(run => waitingForRunner({ status: run.status ?? '' }) && !low(run)).map(run => Date.parse(run.created_at));
  const newestWaiting = waiting.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...waiting);
  return runs
    .filter(run => low(run) && run.status !== 'completed' && Date.parse(run.created_at) < newestWaiting)
    .map(run => ({ id: run.id, workflow: fileOf(run) }));
};

// One read of the repository's runs list per poll, and again on any workflow_run webhook. Fires each value when it
// differs from the one before, and on the first read after its type gains a listener. `runs.run` fires per run instead:
// each run whose listing changed, with its jobs read once when it is seen to end.
export const runsWatcher = () => {
  const last = new Map<string, string>();
  let seen = new Map<number, string>();
  let changes = 0;
  // Only once every ended run's jobs are read does the listing count as seen, so a failed read is tried again.
  const runChanges = async (context: PollContext, runs: ListedRun[]): Promise<Found[]> => {
    if (context.since === null || !context.listens('runs.run')) {
      seen.clear();
    }
    if (!context.listens('runs.run')) {
      return [];
    }
    const listed = runs.toReversed().map(each => ({ run: actionsRun(each), now: JSON.stringify(actionsRun(each)) }));
    const fresh = listed.filter(entry => seen.get(entry.run.id) !== entry.now);
    const found: Found[] = [];
    for (const { run, now } of fresh) {
      const data = ended(run, seen.get(run.id)) ? { ...run, jobs: await runJobDetails(context.github, context.repo, run.id) } : run;
      found.push({ type: 'runs.run', key: `${run.id}:${now}`, data });
    }
    seen = new Map(listed.map(({ run, now }) => [run.id, now]));
    return found;
  };
  const changed = async (context: PollContext): Promise<Found[]> => {
    for (const type of last.keys()) {
      if (context.since === null || !context.listens(type)) {
        last.delete(type);
      }
    }
    const { workflow_runs: runs } = await context.get<{ workflow_runs: ListedRun[] }>('GET /repos/{owner}/{repo}/actions/runs', { per_page: 100 });
    const values: RunsValues = { 'runs.newest': newest(runs), 'runs.ci': ci(runs), 'runs.yield': yieldable(runs) };
    const current = Object.entries(values).flatMap(([type, data]) => {
      const now = JSON.stringify(data);
      if (!context.listens(type) || last.get(type) === now) {
        return [];
      }
      last.set(type, now);
      changes += 1;
      return [{ type, key: `${changes}`, data }];
    });
    return [...current, ...(await runChanges(context, runs))];
  };
  return defineWatcher({
    types: ['runs.newest', 'runs.ci', 'runs.yield', 'runs.run'],
    webhook: { event: 'workflow_run', changes: (_event, context) => changed(context) },
    poll: changed,
  });
};
