import type { Found } from './events.js';
import { defineWatcher } from './events.js';
import { type ApiRun, type Run, toRun, WORKFLOW } from './runs.js';

export type Action = 'requested' | 'in_progress' | 'completed';

// Webhooks name three actions; the API's statuses (queued, waiting, pending and so on) fold into them.
export const actionOf = (status: string | null): Action => {
  if (status === 'completed') {
    return 'completed';
  }
  return status === 'in_progress' ? 'in_progress' : 'requested';
};

const change = (run: ApiRun): Found<Run> => {
  const action = actionOf(run.status);
  return { type: `workflow_run.${action}`, key: `${run.id}:${action}`, data: toRun(run) };
};

// tests.yml runs on main, read with the same request `listRuns` sends, so the two share one etag. An event fires when
// a run's action differs from the last poll; the first poll fires each listed run's current action, so a restart
// re-emits current state. A run's timeout is not told apart from a cancel here: `main.*` does that, at a cost.
export const workflowRunWatcher = () => {
  const last = new Map<number, Action>();
  return defineWatcher({
    types: ['workflow_run.requested', 'workflow_run.in_progress', 'workflow_run.completed'],
    webhook: {
      event: 'workflow_run',
      changes: ({ payload }) => {
        const run = payload.workflow_run;
        return run.path.endsWith(`/${WORKFLOW}`) && run.head_branch === 'main' ? [change(run as ApiRun)] : [];
      },
    },
    poll: async ({ get, since }) => {
      if (since === null) {
        last.clear();
      }
      const { workflow_runs: runs } = await get<{ workflow_runs: ApiRun[] }>('GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs', {
        workflow_id: WORKFLOW,
        branch: 'main',
        per_page: 100,
      });
      const found = runs
        .toReversed()
        .filter(run => last.get(run.id) !== actionOf(run.status))
        .map(change);
      last.clear();
      for (const run of runs) {
        last.set(run.id, actionOf(run.status));
      }
      return found;
    },
  });
};
