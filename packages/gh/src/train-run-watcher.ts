import { createHash } from 'node:crypto';
import type { Found } from './events.js';
import { defineWatcher } from './events.js';
import type { GH } from './gh.js';
import { type ApiJob, type Job, toJob } from './jobs.js';
import { progressOf, type TestsProgress } from './progress.js';
import { type ApiRun, type Run, TRAIN_WORKFLOW, toRun } from './runs.js';

export interface TrainRun {
  run: Run;
  jobs: Job[];
  progress?: TestsProgress | undefined;
  // How long a recent green train run took, the median of the last few, for an estimate of time left (#2725).
  typicalMs?: number | undefined;
}

interface ListedPull {
  head: { ref: string; sha: string };
  base: { ref: string };
}

type CheckRun = Parameters<typeof progressOf>[0][number];

const isTrainHead = (pull: ListedPull) => pull.base.ref === 'main' && (pull.head.ref === 'train' || pull.head.ref.startsWith('train-fix-'));

const RECENT_GREEN = 10;

const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle];
  }
  return sorted.length > 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : undefined;
};

const took = ({ run_started_at: started, created_at: created, updated_at: ended }: ApiRun) => Date.parse(ended ?? '') - Date.parse(started ?? created);

const changed = (data: TrainRun): Found<TrainRun> => ({
  type: 'train_run.activity',
  key: `${data.run.id}:${createHash('sha1').update(JSON.stringify(data)).digest('hex')}`,
  data,
});

// Each open train's run on its head, and while it runs its jobs' steps and its progress check (#2595). Every read is
// conditional, so a run that has not moved since the last poll costs nothing. A run seen running fires once more when
// it completes, with no jobs, so a listener can drop it.
export const trainRunWatcher = () => {
  const running = new Set<number>();
  return defineWatcher({
    types: ['train_run.activity'],
    // A minute, as the train tick read them before (#2574): the progress check changes every five seconds, so a faster
    // poll would spend a full read on almost every one.
    interval: 60_000,
    poll: async ({ get }) => {
      const pulls = await get<ListedPull[]>('GET /repos/{owner}/{repo}/pulls', { state: 'open', per_page: 100 });
      let typical: Promise<number | undefined> | undefined;
      // Read once a poll, and only while a train runs; without it the tab shows no estimate.
      const typicalMs = () => {
        typical ??= get<{ workflow_runs: ApiRun[] }>('GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs', {
          workflow_id: TRAIN_WORKFLOW,
          status: 'success',
          per_page: RECENT_GREEN,
        }).then(
          ({ workflow_runs: green }) => median(green.map(took).filter(ms => Number.isFinite(ms) && ms > 0)),
          () => undefined,
        );
        return typical;
      };
      const found = await Promise.all(
        pulls.filter(isTrainHead).map(async ({ head }): Promise<Found<TrainRun>[]> => {
          const { workflow_runs: runs } = await get<{ workflow_runs: ApiRun[] }>('GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs', {
            workflow_id: TRAIN_WORKFLOW,
            head_sha: head.sha,
            per_page: 1,
          });
          const [listed] = runs;
          if (!listed) {
            return [];
          }
          const run = toRun(listed);
          if (run.status === 'completed') {
            return running.delete(run.id) ? [changed({ run, jobs: [] })] : [];
          }
          running.add(run.id);
          const [{ jobs }, { check_runs: checks }, typicalRun] = await Promise.all([
            get<{ jobs: ApiJob[] }>('GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs', { run_id: run.id, filter: 'latest', per_page: 100 }),
            get<{ check_runs: CheckRun[] }>('GET /repos/{owner}/{repo}/commits/{ref}/check-runs', { ref: run.headSha, per_page: 100 }),
            typicalMs(),
          ]);
          return [changed({ run, jobs: jobs.map(toJob), progress: progressOf(checks), typicalMs: typicalRun })];
        }),
      );
      return found.flat();
    },
  });
};

export interface TrainActivity {
  // A running train run's latest jobs and progress, or undefined while no event has named it.
  of: (runId: number) => TrainRun | undefined;
  stop: () => void;
}

// What each running train run is doing, as gh's train watch last read it (#2595).
export const trainActivity = (events: GH, onChange: () => void = () => undefined): TrainActivity => {
  const known = new Map<number, TrainRun>();
  const stop = events.on('train_run.activity', ({ data }) => {
    if (data.run.status === 'completed') {
      known.delete(data.run.id);
    } else {
      known.set(data.run.id, data);
    }
    onChange();
  });
  return { of: runId => known.get(runId), stop };
};
