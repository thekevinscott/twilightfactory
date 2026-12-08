import type { Octokit } from '@octokit/rest';
import type { Found } from './events.js';
import { defineWatcher } from './events.js';
import { failedJobs } from './jobs.js';
import { type ApiRun, PR_WORKFLOW, type Run, toRun } from './runs.js';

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

const failures = async (github: Octokit, repo: string, runId: number): Promise<string[]> =>
  (await failedJobs(github, repo, runId).catch(() => [])).flatMap(
    job => job.failingTests ?? [[`${job.name}: failed in step ${job.step}`, job.error].filter(Boolean).join(': ')],
  );

// A run that ended over this long ago is no `tf test`'s still waiting, so its jobs are not read.
const RECENT_MS = 60 * 60 * 1000;
const recent = (run: ApiRun) => Date.now() - Date.parse(run.updated_at ?? run.created_at) < RECENT_MS;

type BranchRun = ApiRun & { head_branch?: string | null };

const ours = (run: BranchRun) => (run.head_branch ?? '').startsWith(TEST_REF_PREFIX);

const completed = async (github: Octokit, repo: string, run: BranchRun): Promise<Found<TestRun>> => ({
  type: 'test_run.completed',
  key: `${run.id}`,
  data: { ...toRun(run), branch: run.head_branch ?? '', failures: run.conclusion === 'success' ? [] : await failures(github, repo, run.id) },
});

// pr-tests.yml runs on `tf-test/` refs that ended in the last hour: one read for every waiting `tf test`. A run's
// failed jobs are read once, when it is first seen complete.
export const testRunWatcher = () => {
  const done = new Set<number>();
  return defineWatcher({
    types: ['test_run.completed'],
    webhook: {
      event: 'workflow_run',
      changes: async ({ payload }, { github, repo }) => {
        const run = payload.workflow_run as unknown as BranchRun;
        if (!(payload.workflow_run.path.endsWith(`/${PR_WORKFLOW}`) && ours(run) && run.status === 'completed') || done.has(run.id)) {
          return [];
        }
        done.add(run.id);
        return [await completed(github, repo, run)];
      },
    },
    poll: async ({ get, github, repo }) => {
      const { workflow_runs: runs } = await get<{ workflow_runs: BranchRun[] }>('GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs', {
        workflow_id: PR_WORKFLOW,
        per_page: 100,
      });
      const fresh = runs.filter(run => ours(run) && run.status === 'completed' && recent(run) && !done.has(run.id));
      for (const run of fresh) {
        done.add(run.id);
      }
      return Promise.all(fresh.map(run => completed(github, repo, run)));
    },
  });
};
