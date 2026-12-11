import type { Octokit } from '@octokit/rest';
import { runJobDetails } from './jobs.js';
import { asEvent } from './request-path.js';
import { type ActionsRun, actionsRun, type ListedRun, recent } from './runs-watcher.js';

const PER_PAGE = 100;

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// Each failed run the runs watch leaves without jobs, because it ended over an hour before tf saw it, newest first,
// with its jobs and failing tests (#2913). `known` skips a run before its jobs are read. GitHub lists at most 1,000
// runs filtered by status. Its reads go as the runs watch's own, not as plain reads.
export const pastFailedRuns = async function* pastFailedRuns(github: Octokit, repo: string, known: (id: number) => boolean): AsyncGenerator<ActionsRun> {
  for (let page = 1; ; page += 1) {
    const { data } = await asEvent(() => github.rest.actions.listWorkflowRunsForRepo({ ...split(repo), status: 'failure', per_page: PER_PAGE, page }));
    for (const listed of data.workflow_runs as ListedRun[]) {
      const run = actionsRun(listed);
      if (run.status === 'completed' && !recent(run) && !known(run.id)) {
        yield { ...run, jobs: await asEvent(() => runJobDetails(github, repo, run.id)) };
      }
    }
    if (data.workflow_runs.length < PER_PAGE) {
      return;
    }
  }
};
