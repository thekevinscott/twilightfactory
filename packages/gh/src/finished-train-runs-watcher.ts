import { createHash } from 'node:crypto';
import type { Octokit } from '@octokit/rest';
import { defineWatcher } from './events.js';
import type { GH } from './gh.js';
import { type ApiRun, isTrainBranch, type Run, TRAIN_WORKFLOW, toRun } from './runs.js';

export interface FinishedTrainRun extends Run {
  headBranch: string;
}

// The last 100 finished `train-tests.yml` runs on train branches, newest first, as one event whenever the list changes
// (#2817). A feeder's own run of the workflow skips every job, so its branch leaves it out. The read is conditional, so
// a list that has not moved costs nothing.
export const finishedTrainRunsWatcher = () =>
  defineWatcher({
    types: ['train_runs.finished'],
    // The counts it feeds are over a day, so five minutes is fresh enough.
    interval: 5 * 60_000,
    poll: async ({ get }) => {
      // A repository without trains has no such workflow, and no train runs.
      const { workflow_runs: listed } = await get<{ workflow_runs: (ApiRun & { head_branch?: string | null })[] }>(
        'GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs',
        { workflow_id: TRAIN_WORKFLOW, status: 'completed', per_page: 100 },
      ).catch((error: { status?: number }) => {
        if (error.status === 404) {
          return { workflow_runs: [] };
        }
        throw error;
      });
      const runs = listed
        .filter(run => isTrainBranch(run.head_branch ?? ''))
        .map((run): FinishedTrainRun => Object.assign(toRun(run), { headBranch: run.head_branch ?? '' }));
      const key = createHash('sha1')
        .update(JSON.stringify(runs.map(({ id, conclusion }) => [id, conclusion])))
        .digest('hex');
      return [{ type: 'train_runs.finished', key, data: runs }];
    },
  });

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// The same list, read once, for a command that runs without the loop's watch (#3216).
export const listFinishedTrainRuns = async (github: Octokit, repo: string): Promise<FinishedTrainRun[]> => {
  const { data } = await github.rest.actions
    .listWorkflowRuns({ ...split(repo), workflow_id: TRAIN_WORKFLOW, status: 'completed', per_page: 100 })
    .catch((error: { status?: number }) => {
      if (error.status === 404) {
        return { data: { workflow_runs: [] } };
      }
      throw error;
    });
  return data.workflow_runs
    .filter(run => isTrainBranch(run.head_branch ?? ''))
    .map((run): FinishedTrainRun => Object.assign(toRun(run), { headBranch: run.head_branch ?? '' }));
};

export interface FinishedTrainRuns {
  // The list gh's watch last read, or undefined before its first read.
  list: () => FinishedTrainRun[] | undefined;
  stop: () => void;
}

// Watches only once something asks, so a loop whose system tab is never open sends nothing for it.
export const finishedTrainRuns = (events: GH, onChange: () => void = () => undefined): FinishedTrainRuns => {
  let known: FinishedTrainRun[] | undefined;
  let stop: (() => void) | undefined;
  return {
    list: () => {
      stop ??= events.on('train_runs.finished', ({ data }) => {
        known = data;
        onChange();
      });
      return known;
    },
    stop: () => stop?.(),
  };
};
