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

// The repository's runs newer than run `after`, every run without it, newest first, a page of 100 at a time (#2707).
// A run started mid-read pushes older ones onto the next page, so a run can come twice but none is skipped.
// It starts gh's runs feed, so it goes as an event read, as the watch's listing of the same runs does (#2652).
export const runHistory = async function* runHistory(github: Octokit, repo: string, after?: number): AsyncGenerator<ActionsRun[]> {
  for (let page = 1; ; page += 1) {
    const { data } = await asEvent(() => github.rest.actions.listWorkflowRunsForRepo({ ...split(repo), per_page: PER_PAGE, page }), 'runs history');
    const runs = (data.workflow_runs as ListedRun[]).map(actionsRun);
    const newer = after === undefined ? runs : runs.filter(run => run.id > after);
    yield newer;
    if (newer.length < runs.length || runs.length < PER_PAGE) {
      return;
    }
  }
};
