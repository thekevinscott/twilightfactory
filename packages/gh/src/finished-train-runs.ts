import type { Octokit } from '@octokit/rest';
import { isTrainBranch, type Run, TRAIN_WORKFLOW, toRun } from './runs.js';

export interface FinishedTrainRun extends Run {
  headBranch: string;
}

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// The last 100 finished `train-tests.yml` runs on train branches, newest first, read once for a command that runs
// without the loop (#3216). A feeder's own run of the workflow skips every job, so its branch leaves it out.
export const listFinishedTrainRuns = async (github: Octokit, repo: string): Promise<FinishedTrainRun[]> => {
  const { data } = await github.rest.actions
    .listWorkflowRuns({ ...split(repo), workflow_id: TRAIN_WORKFLOW, status: 'completed', per_page: 100 })
    .catch((error: { status?: number }) => {
      // A repository without trains has no such workflow, and no train runs.
      if (error.status === 404) {
        return { data: { workflow_runs: [] } };
      }
      throw error;
    });
  return data.workflow_runs
    .filter(run => isTrainBranch(run.head_branch ?? ''))
    .map((run): FinishedTrainRun => Object.assign(toRun(run), { headBranch: run.head_branch ?? '' }));
};
