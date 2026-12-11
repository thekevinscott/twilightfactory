import type { Octokit } from '@octokit/rest';
import { type Kind, startRun, WORKFLOW } from './index.js';

// tf sets this on main's head right after it dispatches tests there.
export const TESTS_STATUS = 'tf/tests';

// GitHub can take a few seconds to list a dispatched run, so a head marked this recently is not dispatched again.
// Past it with the state still GO, the dispatch was lost.
const DISPATCH_GRACE = 5 * 60 * 1000;

// GitHub can list a commit's statuses a moment before the one just written shows, and tf's loop reruns main right away.
// So a GO waits a little for its own mark, or the rerun dispatches again (#1706).
const MARK_SHOWS_TRIES = 5;
const MARK_SHOWS_EVERY = 500;

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// tf's newest tf/tests mark on `sha`: pending once a dispatch went through, error once GitHub refused one.
const lastMark = async (github: Octokit, repo: string, sha: string) => {
  const { data } = await github.rest.repos.listCommitStatusesForRef({ ...split(repo), ref: sha, per_page: 100 });
  return data.find(({ context }) => context === TESTS_STATUS);
};

// When tf last dispatched tests on `sha`, if it ever did and GitHub took it.
export const testsDispatchedAt = async (github: Octokit, repo: string, sha: string): Promise<Date | undefined> => {
  const status = await lastMark(github, repo, sha);
  return status?.state === 'pending' ? new Date(status.created_at) : undefined;
};

// Whether GitHub refused tf's last dispatch of tests on `sha`, for the pane (#1343).
export const testsDispatchFailed = async (github: Octokit, repo: string, sha: string): Promise<boolean> =>
  (await lastMark(github, repo, sha))?.state === 'error';

const mark = async (github: Octokit, repo: string, sha: string, state: 'pending' | 'error', description: string) => {
  await github.rest.repos.createCommitStatus({ ...split(repo), sha, state, context: TESTS_STATUS, description });
};

export const markTestsDispatched = (github: Octokit, repo: string, sha: string, kind: Kind): Promise<void> =>
  mark(github, repo, sha, 'pending', `tf dispatched ${WORKFLOW} (${kind})`);

type Mark = Awaited<ReturnType<typeof lastMark>>;

const fresh = (status: Mark): boolean => status?.state === 'pending' && Date.now() - new Date(status.created_at).getTime() < DISPATCH_GRACE;

const markShows = async (github: Octokit, repo: string, sha: string) => {
  for (let tries = 0; tries < MARK_SHOWS_TRIES; tries += 1) {
    if (fresh(await lastMark(github, repo, sha))) {
      return;
    }
    await new Promise(resolve => {
      setTimeout(resolve, MARK_SHOWS_EVERY);
    });
  }
};

// Dispatches tests on main and marks `sha`, unless tf marked it within the grace: then it returns that mark's time.
// A refused dispatch marks `sha` once per streak, as GitHub caps the statuses on one commit, and still rejects.
export const dispatchOnce = async (github: Octokit, dispatcher: Octokit, repo: string, sha: string, kind: Kind): Promise<Date | undefined> => {
  const last = await lastMark(github, repo, sha);
  if (last && fresh(last)) {
    return new Date(last.created_at);
  }
  try {
    await startRun(dispatcher, repo, kind);
  } catch (error) {
    if (last?.state !== 'error') {
      await mark(github, repo, sha, 'error', `tf could not dispatch ${WORKFLOW}`).catch(() => undefined);
    }
    throw error;
  }
  await markTestsDispatched(github, repo, sha, kind);
  await markShows(github, repo, sha);
  return undefined;
};

// tf sets this on a failed run's commit when it files that run's red issue. GitHub's issue lists can lag a new issue
// by seconds, and a commit's statuses don't, so the next pass sees the issue (#1775).
export const RED_ISSUE_STATUS = 'tf/red-issue';

const redIssueMark = (runId: number) => new RegExp(`^tf filed #(\\d+) for run ${runId}$`);

export const markRedIssue = async (github: Octokit, repo: string, sha: string, runId: number, issue: { number: number; url: string }): Promise<void> => {
  await github.rest.repos.createCommitStatus({
    ...split(repo),
    sha,
    state: 'failure',
    context: RED_ISSUE_STATUS,
    description: `tf filed #${issue.number} for run ${runId}`,
    target_url: issue.url,
  });
};

// Whether tf filed a fixer's issue for `sha`, for any run and whether or not it is still open (#2464).
export const fixerFiled = async (github: Octokit, repo: string, sha: string): Promise<boolean> => {
  const { data } = await github.rest.repos.listCommitStatusesForRef({ ...split(repo), ref: sha, per_page: 100 });
  return data.some(({ context }) => context === RED_ISSUE_STATUS);
};

// The issues tf marked as filed for run `runId` on `sha`, that are still open.
export const markedRedIssues = async (github: Octokit, repo: string, sha: string, runId: number): Promise<number[]> => {
  const { data } = await github.rest.repos.listCommitStatusesForRef({ ...split(repo), ref: sha, per_page: 100 });
  const numbers = [
    ...new Set(
      data
        .filter(({ context }) => context === RED_ISSUE_STATUS)
        .map(({ description }) => Number(description?.match(redIssueMark(runId))?.[1]))
        .filter(number => number > 0),
    ),
  ];
  const open = await Promise.all(numbers.map(async number => (await github.rest.issues.get({ ...split(repo), issue_number: number })).data.state !== 'closed'));
  return numbers.filter((_, index) => open[index]);
};
