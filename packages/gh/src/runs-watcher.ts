import type { Found, PollContext } from './events.js';
import { defineWatcher } from './events.js';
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

export const CI_WORKFLOWS = [WORKFLOW, TRAIN_WORKFLOW, PR_WORKFLOW];

type ListedRun = ApiRun & { path: string; head_branch: string | null };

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

const ci = (runs: ListedRun[]): CiActivity => {
  const own = runs.filter(run => CI_WORKFLOWS.includes(fileOf(run)));
  const times = own.flatMap(run => [run.created_at, run.run_started_at, run.updated_at].map(at => Date.parse(at ?? '') || 0));
  return { going: own.some(run => run.status !== 'completed'), last: times.length === 0 ? null : Math.max(...times) };
};

// One read of the repository's runs list per poll, and again on any workflow_run webhook. Fires each value when it
// differs from the one before, and on the first read after its type gains a listener.
export const runsWatcher = () => {
  const last = new Map<string, string>();
  let changes = 0;
  const changed = async (context: PollContext): Promise<Found[]> => {
    for (const type of last.keys()) {
      if (context.since === null || !context.listens(type)) {
        last.delete(type);
      }
    }
    const { workflow_runs: runs } = await context.get<{ workflow_runs: ListedRun[] }>('GET /repos/{owner}/{repo}/actions/runs', { per_page: 100 });
    const values: RunsValues = { 'runs.newest': newest(runs), 'runs.ci': ci(runs) };
    return Object.entries(values).flatMap(([type, data]) => {
      const seen = JSON.stringify(data);
      if (!context.listens(type) || last.get(type) === seen) {
        return [];
      }
      last.set(type, seen);
      changes += 1;
      return [{ type, key: `${changes}`, data }];
    });
  };
  return defineWatcher({
    types: ['runs.newest', 'runs.ci'],
    webhook: { event: 'workflow_run', changes: (_event, context) => changed(context) },
    poll: changed,
  });
};
