import type { Octokit } from '@octokit/rest';
import { type Kind, startRun, WORKFLOW } from './index.js';

// tf sets this on main's head right after it dispatches tests there.
export const TESTS_STATUS = 'tf/tests';

// One commit status as tf keeps it in its store (#3396). `createdAt` is GitHub's, or the write's time when GitHub sent none.
export interface CommitStatus {
  id: number | null;
  context: string;
  state: string;
  description: string | null;
  url: string | null;
  createdAt: string;
}

// Where tf keeps the statuses it reads: dispatchOnce reads its marks there and puts each one it writes.
export interface CommitStatusStore {
  // tf's newest `tf/tests` mark on `sha`.
  lastTestsMark: (sha: string) => Promise<CommitStatus | undefined>;
  put: (sha: string, statuses: CommitStatus[]) => Promise<void>;
}

// GitHub can take a few seconds to list a dispatched run, so a head marked this recently is not dispatched again.
// Past it with the state still GO, the dispatch was lost.
const DISPATCH_GRACE = 5 * 60 * 1000;

// The store can show a mark a moment after it is put, and tf's loop reruns main right away.
// So a GO waits a little for its own mark, or the rerun dispatches again (#1706).
const MARK_SHOWS_TRIES = 5;
const MARK_SHOWS_EVERY = 500;

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

interface ApiStatus {
  id?: number;
  context: string;
  state: string;
  description?: string | null;
  target_url?: string | null;
  created_at?: string;
}

const toStatus = (status: ApiStatus): CommitStatus => ({
  id: Number.isInteger(status.id) ? (status.id as number) : null,
  context: status.context,
  state: status.state,
  description: status.description ?? null,
  url: status.target_url ?? null,
  createdAt: status.created_at ?? new Date().toISOString(),
});

// A commit's statuses, newest first, for gh's main watcher, which keeps tf's store current.
export const listStatuses = async (github: Octokit, repo: string, sha: string): Promise<CommitStatus[]> => {
  const { data } = await github.rest.repos.listCommitStatusesForRef({ ...split(repo), ref: sha, per_page: 100 });
  return (data as ApiStatus[]).map(toStatus);
};

// Whether GitHub refused tf's last dispatch of tests, from a commit's statuses, for the pane (#1343).
export const dispatchFailedIn = (statuses: CommitStatus[]): boolean => statuses.find(({ context }) => context === TESTS_STATUS)?.state === 'error';

const mark = async (github: Octokit, repo: string, sha: string, state: 'pending' | 'error', description: string): Promise<CommitStatus> => {
  const { data } = await github.rest.repos.createCommitStatus({ ...split(repo), sha, state, context: TESTS_STATUS, description });
  return toStatus({ ...(data as ApiStatus), context: TESTS_STATUS, state, description });
};

const fresh = (status: CommitStatus | undefined): boolean => status?.state === 'pending' && Date.now() - new Date(status.createdAt).getTime() < DISPATCH_GRACE;

const markShows = async (store: CommitStatusStore, sha: string) => {
  for (let tries = 0; tries < MARK_SHOWS_TRIES; tries += 1) {
    if (fresh(await store.lastTestsMark(sha))) {
      return;
    }
    await new Promise(resolve => {
      setTimeout(resolve, MARK_SHOWS_EVERY);
    });
  }
};

// Dispatches tests on main and marks `sha`, unless tf marked it within the grace: then it returns that mark's time.
// A refused dispatch marks `sha` once per streak, as GitHub caps the statuses on one commit, and still rejects.
export const dispatchOnce = async (
  github: Octokit,
  dispatcher: Octokit,
  repo: string,
  sha: string,
  kind: Kind,
  store: CommitStatusStore,
): Promise<Date | undefined> => {
  const last = await store.lastTestsMark(sha);
  if (last && fresh(last)) {
    return new Date(last.createdAt);
  }
  try {
    await startRun(dispatcher, repo, kind);
  } catch (error) {
    if (last?.state !== 'error') {
      await mark(github, repo, sha, 'error', `tf could not dispatch ${WORKFLOW}`)
        .then(status => store.put(sha, [status]))
        .catch(() => undefined);
    }
    throw error;
  }
  await store.put(sha, [await mark(github, repo, sha, 'pending', `tf dispatched ${WORKFLOW} (${kind})`)]);
  await markShows(store, sha);
  return undefined;
};

// tf sets this on a failed run's commit when it files that run's red issue. GitHub's issue lists can lag a new issue
// by seconds, and a commit's statuses don't, so the next pass sees the issue (#1775).
export const RED_ISSUE_STATUS = 'tf/red-issue';

export const markRedIssue = async (
  github: Octokit,
  repo: string,
  sha: string,
  runId: number,
  issue: { number: number; url: string },
): Promise<CommitStatus> => {
  const description = `tf filed #${issue.number} for run ${runId}`;
  const { data } = await github.rest.repos.createCommitStatus({
    ...split(repo),
    sha,
    state: 'failure',
    context: RED_ISSUE_STATUS,
    description,
    target_url: issue.url,
  });
  return toStatus({ target_url: issue.url, ...(data as ApiStatus), context: RED_ISSUE_STATUS, state: 'failure', description });
};

// Whether tf filed a fixer's issue, for any run and whether or not it is still open, from a commit's statuses (#2464).
export const fixerFiledIn = (statuses: CommitStatus[]): boolean => statuses.some(({ context }) => context === RED_ISSUE_STATUS);
