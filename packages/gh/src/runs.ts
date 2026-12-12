import type { Octokit } from '@octokit/rest';

// Conventions tf sets up in every repo.
export const WORKFLOW = 'tests.yml';
// Agents check their pull requests with this one; tests.yml runs only on main and on fixes for a red main.
export const PR_WORKFLOW = 'pr-tests.yml';
export const RED_LABEL = 'red';

export type Kind = 'plain' | 'measured';

export interface Run {
  id: number;
  status: string;
  conclusion: string;
  createdAt: string;
  headSha: string;
  displayTitle: string;
  url: string;
  // When its latest attempt started, and when GitHub last touched it: a finished run's end.
  startedAt?: string;
  updatedAt?: string;
}

// A workflow marks its runs low priority with a `run-name:` that starts with this, so the runs list alone tells them from
// normal runs (#2816).
export const LOW_PRIORITY = '[low]';
export const isLowPriority = (run: Pick<Run, 'displayTitle'>) => run.displayTitle.startsWith(LOW_PRIORITY);

export const runKind = (run: Pick<Run, 'displayTitle'>): Kind => (run.displayTitle.includes('(measured)') ? 'measured' : 'plain');

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

export interface ApiRun {
  id: number;
  status: string | null;
  conclusion: string | null;
  created_at: string;
  head_sha: string;
  display_title: string;
  html_url: string;
  run_started_at?: string | null;
  updated_at?: string;
}

export const toRun = (run: ApiRun): Run => ({
  id: run.id,
  status: run.status ?? '',
  conclusion: run.conclusion ?? '',
  createdAt: run.created_at,
  headSha: run.head_sha,
  displayTitle: run.display_title,
  url: run.html_url,
  startedAt: run.run_started_at ?? undefined,
  updatedAt: run.updated_at,
});

// The workflow sets `run-name: Tests (${{ inputs.kind }})`, so the kind shows in the title.
const runs = async (github: Octokit, repo: string, perPage: number, branch = 'main', workflow = WORKFLOW): Promise<Run[]> => {
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...split(repo),
    workflow_id: workflow,
    branch,
    per_page: perPage,
  });
  return data.workflow_runs.map(toRun);
};

// GitHub reports a job that hit `timeout-minutes` as cancelled, same as a manual cancel; only this annotation tells them apart.
export const TIMEOUT_ANNOTATION = 'The job has exceeded the maximum execution time';

// Whether a cancelled run's jobs hit their timeout. Plain readers ask tf's copy of the run's annotations (#3394); none
// asked, a cancelled run stays cancelled.
export type TimedOut = (runId: number) => Promise<boolean>;
const neverTimedOut: TimedOut = async () => false;

// The main watch's own read, on gh's event path.
export const githubTimedOut =
  (github: Octokit, repo: string): TimedOut =>
  async runId => {
    const { data } = await github.rest.actions.listJobsForWorkflowRun({ ...split(repo), run_id: runId, per_page: 100 });
    const cancelled = data.jobs.filter(job => job.conclusion === 'cancelled');
    for (const job of cancelled) {
      const annotations = await github.rest.checks.listAnnotations({ ...split(repo), check_run_id: job.id, per_page: 100 });
      if (annotations.data.some(annotation => annotation.message?.startsWith(TIMEOUT_ANNOTATION))) {
        return true;
      }
    }
    return false;
  };

const settle = async (run: Run, timedOut: TimedOut): Promise<Run> =>
  run.status === 'completed' && run.conclusion === 'cancelled' && (await timedOut(run.id)) ? { ...run, conclusion: 'timed_out' } : run;

export const isGreen = (run: Run) => run.status === 'completed' && run.conclusion === 'success';

// How long a finished run took, in seconds, or null when GitHub did not say.
export const duration = ({ startedAt, updatedAt }: Run) => {
  const seconds = (Date.parse(updatedAt ?? '') - Date.parse(startedAt ?? '')) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : null;
};

export const isRed = (run: Run) => run.status === 'completed' && (run.conclusion === 'failure' || run.conclusion === 'timed_out');

// Cancelled, skipped and similar runs never finished testing, so tf acts as if they never happened.
// Created but no job started: on a run tf just started, the runners are full (#2330).
export const waitingForRunner = (run: Pick<Run, 'status'>) => ['queued', 'pending', 'requested'].includes(run.status);

export const tested = (run: Run) => run.status !== 'completed' || run.conclusion === 'success' || isRed(run);

// Picks from one listing, settling each candidate once however many picks read it.
export const picker = (listedRuns: Run[], timedOut: TimedOut = neverTimedOut) => {
  const settled = new Map<number, Promise<Run>>();
  const settledRun = (listed: Run) => {
    const known = settled.get(listed.id) ?? settle(listed, timedOut);
    settled.set(listed.id, known);
    return known;
  };
  return async (keep: (run: Run) => boolean, title = ''): Promise<Run | null> => {
    for (const listed of listedRuns) {
      if (!listed.displayTitle.includes(title)) {
        continue;
      }
      const run = await settledRun(listed);
      if (keep(run)) {
        return run;
      }
    }
    return null;
  };
};

export const listRuns = (github: Octokit, repo: string) => runs(github, repo, 100);

const newest = async (
  github: Octokit,
  repo: string,
  keep: (run: Run) => boolean,
  branch = 'main',
  workflow = WORKFLOW,
  timedOut: TimedOut = neverTimedOut,
): Promise<Run | null> => picker(await runs(github, repo, 100, branch, workflow), timedOut)(keep);

export const recentRuns = async (github: Octokit, repo: string, count = 10, workflow = WORKFLOW, timedOut: TimedOut = neverTimedOut): Promise<Run[]> => {
  const listedRuns = await runs(github, repo, count, 'main', workflow);
  const settled: Run[] = [];
  for (const run of listedRuns) {
    settled.push(await settle(run, timedOut));
  }
  return settled;
};

export const TRAIN_WORKFLOW = 'train-tests.yml';

// `train` and every other train by kind (#2580); `train-fix-<N>` is the old name of the others.
export const isTrainBranch = (branch: string) => /^(?:train|train-\d+|split-\d+-(?:\d+-)?[ab]+|fork-\d+|culprit-\d+|train-fix-\d+)$/.test(branch);

// The last finished runs of a train or fix train, newest first. Feeders' runs of the workflow skip every job (#1800).
export const trainRuns = async (
  github: Octokit,
  repo: string,
  count: number,
  workflow = TRAIN_WORKFLOW,
  timedOut: TimedOut = neverTimedOut,
): Promise<(Run & { headBranch: string })[]> => {
  const { data } = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: workflow, status: 'completed', per_page: 100 });
  const found: (Run & { headBranch: string })[] = [];
  for (const run of data.workflow_runs) {
    const headBranch = run.head_branch ?? '';
    if (found.length === count) {
      break;
    }
    if (!isTrainBranch(headBranch)) {
      continue;
    }
    const settled = await settle(toRun(run), timedOut);
    if (settled.status === 'completed' && tested(settled)) {
      found.push({ ...settled, headBranch });
    }
  }
  return found;
};

export const lastCompletedRun = (github: Octokit, repo: string, timedOut: TimedOut = neverTimedOut): Promise<Run | null> =>
  newest(github, repo, run => run.status === 'completed' && tested(run), 'main', WORKFLOW, timedOut);

export const lastBranchRun = (github: Octokit, repo: string, branch: string, workflow = WORKFLOW, timedOut: TimedOut = neverTimedOut): Promise<Run | null> =>
  newest(github, repo, tested, branch, workflow, timedOut);

// The newest run of the workflow on one commit, or null.
export const headRun = async (github: Octokit, repo: string, sha: string, workflow = WORKFLOW): Promise<Run | null> => {
  const { data } = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: workflow, head_sha: sha, per_page: 1 });
  const [run] = data.workflow_runs;
  return run ? toRun(run) : null;
};

export const openRedIssues = async (github: Octokit, repo: string): Promise<number[]> => {
  const { data } = await github.rest.issues.listForRepo({ ...split(repo), labels: RED_LABEL, state: 'open', per_page: 100 });
  return data.filter(issue => !issue.pull_request).map(issue => issue.number);
};

// Each open red issue with the commit main's run failed on, as its body names it (#2464). Trains built on that commit
// are cancelled while it fails (#3542).
export const openRedCommits = async (github: Octokit, repo: string): Promise<{ number: number; sha: string | undefined }[]> => {
  const { data } = await github.rest.issues.listForRepo({ ...split(repo), labels: RED_LABEL, state: 'open', per_page: 100 });
  return data
    .filter(issue => !issue.pull_request)
    .map(issue => ({ number: issue.number, sha: / on main failed at (?<sha>[0-9a-f]{40})/.exec(issue.body ?? '')?.groups?.sha }));
};

type ApiIssue = Awaited<ReturnType<Octokit['rest']['issues']['listForRepo']>>['data'][number];
const labelled = (issue: ApiIssue, label: string) => issue.labels.some(each => (typeof each === 'string' ? each : each.name) === label);

// With their bodies, so tf can tell whether one already names a failed run (#830).
// Unfiltered: the label-filtered list lags an issue created seconds ago (#1075).
export const openRedIssueBodies = async (github: Octokit, repo: string): Promise<{ number: number; title: string; body: string }[]> => {
  const open = await github.paginate(github.rest.issues.listForRepo, { ...split(repo), state: 'open', sort: 'created', direction: 'desc', per_page: 100 });
  return open
    .filter(issue => !issue.pull_request && labelled(issue, RED_LABEL))
    .map(issue => ({ number: issue.number, title: issue.title, body: issue.body ?? '' }));
};

export const headSha = async (github: Octokit, repo: string): Promise<string> => (await github.rest.repos.getCommit({ ...split(repo), ref: 'HEAD' })).data.sha;

// Cancels a low-priority run so a normal run goes first (#2644, #2816). GitHub answers 409 for one that already finished, which is what was wanted.
export const cancelRun = async (github: Octokit, repo: string, runId: number): Promise<void> => {
  await github.rest.actions.cancelWorkflowRun({ ...split(repo), run_id: runId }).catch((error: unknown) => {
    if ((error as { status?: number }).status !== 409) {
      throw error;
    }
  });
};

// Dispatches a workflow on main with the inputs an agent's config names (#2643).
export const dispatchWorkflow = async (github: Octokit, repo: string, workflow: string, inputs: Record<string, string>): Promise<void> => {
  await github.rest.actions.createWorkflowDispatch({ ...split(repo), workflow_id: workflow, ref: 'main', inputs });
};

// The tests runs on main that passed or failed, oldest first by when they finished: each one created since `day`, a UTC
// instant such as `2026-12-07T05:00:00Z`, and the newest one before it, so main's state at the start is known (#3218).
export const mainVerdicts = async (github: Octokit, repo: string, day: string): Promise<Run[]> => {
  const list = async (created: string, page: number) =>
    (
      await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: WORKFLOW, branch: 'main', status: 'completed', created, per_page: 100, page })
    ).data.workflow_runs.map(toRun);
  const verdict = (run: Run) => isGreen(run) || isRed(run);
  const since: Run[] = [];
  for (let page = 1; ; page += 1) {
    const listed = await list(`>=${day}`, page);
    since.push(...listed.filter(run => run.createdAt >= day));
    if (listed.length < 100) {
      break;
    }
  }
  const before = (await list(`<${day}`, 1)).find(run => run.createdAt < day && verdict(run));
  const finished = (run: Run) => Date.parse(run.updatedAt ?? run.createdAt);
  return [...(before ? [before] : []), ...since.filter(verdict)].sort((a, b) => finished(a) - finished(b));
};
