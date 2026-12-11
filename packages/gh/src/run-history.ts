import type { Octokit } from '@octokit/rest';
import { asEvent } from './request-path.js';
import { type ActionsRun, actionsRun, type ListedRun } from './runs-watcher.js';

const PER_PAGE = 100;

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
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
