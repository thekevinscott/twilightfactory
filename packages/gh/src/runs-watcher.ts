import type { Found, PollContext } from './events.js';
import { defineWatcher } from './events.js';
import type { RunJob } from './jobs.js';
import { type ApiRun, PR_WORKFLOW, type Run, toRun, TRAIN_WORKFLOW, WORKFLOW } from './runs.js';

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
}

// One run of any workflow, as tf keeps it in the checkout for dirsql (#2688). tf adds `jobs` once the run has ended.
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

export type ListedRun = ApiRun & {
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

export const actionsRun = (run: ListedRun): ActionsRun => ({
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

const ci = (runs: ListedRun[]): CiActivity => {
  const own = runs.filter(run => CI_WORKFLOWS.includes(fileOf(run)));
  const times = own.flatMap(run => [run.created_at, run.run_started_at, run.updated_at].map(at => Date.parse(at ?? '') || 0));
  return { going: own.some(run => run.status !== 'completed'), last: times.length === 0 ? null : Math.max(...times) };
};

// One read of the repository's runs list per poll, and again on any workflow_run webhook. Fires each value when it
// differs from the one before, and on the first read after its type gains a listener. `runs.run` fires per run instead:
// each run whose listing changed, without jobs: its listener knows which runs it already has them for (#2707).
export const runsWatcher = () => {
  const last = new Map<string, string>();
  let seen = new Map<number, string>();
  let changes = 0;
  const runChanges = (context: PollContext, runs: ListedRun[]): Found[] => {
    if (context.since === null || !context.listens('runs.run')) {
      seen.clear();
    }
    if (!context.listens('runs.run')) {
      return [];
    }
    const listed = runs.toReversed().map(each => ({ run: actionsRun(each), now: JSON.stringify(actionsRun(each)) }));
    const found = listed
      .filter(entry => seen.get(entry.run.id) !== entry.now)
      .map(({ run, now }) => ({ type: 'runs.run', key: `${run.id}:${now}`, data: run }));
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
    const values: RunsValues = { 'runs.newest': newest(runs), 'runs.ci': ci(runs) };
    const current = Object.entries(values).flatMap(([type, data]) => {
      const now = JSON.stringify(data);
      if (!context.listens(type) || last.get(type) === now) {
        return [];
      }
      last.set(type, now);
      changes += 1;
      return [{ type, key: `${changes}`, data }];
    });
    return [...current, ...runChanges(context, runs)];
  };
  return defineWatcher({
    types: ['runs.newest', 'runs.ci', 'runs.run'],
    webhook: { event: 'workflow_run', changes: (_event, context) => changed(context) },
    poll: changed,
  });
};
