import type { Octokit } from '@octokit/rest';
import { failureText, type RunJob } from './jobs.js';
import { PR_WORKFLOW, type Run } from './runs.js';

// `tf test` pushes an agent's commits to a ref under this prefix and dispatches pr-tests.yml on it.
export const TEST_REF_PREFIX = 'tf-test/';

export interface TestRun extends Run {
  branch: string;
  // Each failed job's failing tests with their messages, or why its tests never ran.
  failures: string[];
}

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// Dispatches pr-tests.yml on `ref` with the vitest args to run. GitHub answers with the run's id when it can.
export const dispatchTests = async (github: Octokit, repo: string, ref: string, args: string[]): Promise<number | undefined> => {
  const { data } = await github.request('POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches', {
    ...split(repo),
    workflow_id: PR_WORKFLOW,
    ref,
    inputs: { args: JSON.stringify(args) },
    return_run_details: true,
  });
  const id = (data as { workflow_run_id?: unknown } | undefined)?.workflow_run_id;
  return typeof id === 'number' ? id : undefined;
};

export const isTestRun = (workflow: string, branch: string) => workflow === PR_WORKFLOW && branch.startsWith(TEST_REF_PREFIX);

export const testFailures = (jobs: RunJob[]): string[] =>
  jobs.flatMap(job => {
    if (job.failures !== undefined && job.failures.length > 0) {
      return job.failures.map(failureText);
    }
    return job.step === undefined ? [] : [[`${job.name}: failed in step ${job.step}`, job.error].filter(Boolean).join(': ')];
  });
