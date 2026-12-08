import type { Octokit } from '@octokit/rest';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

export interface OpenPull {
  number: number;
  nodeId: string;
  draft: boolean;
  head: string;
  base: string;
  headSha: string;
  url: string;
  autoMerge: boolean;
  labels: string[];
}

// The same URL as openPullsEndpoint, so this read and the hub's poll share one ETag.
export const openPulls = async (github: Octokit, repo: string): Promise<OpenPull[]> =>
  (await github.rest.pulls.list({ ...split(repo), state: 'open', per_page: 100 })).data.map(item => ({
    number: item.number,
    nodeId: item.node_id,
    draft: item.draft ?? false,
    head: item.head.ref,
    base: item.base.ref,
    headSha: item.head.sha,
    url: item.html_url,
    autoMerge: item.auto_merge !== null,
    labels: item.labels.map(({ name }) => name),
  }));

export type RecentPullRequest = Awaited<ReturnType<Octokit['rest']['pulls']['list']>>['data'][number];

// The 100 most recently updated pull requests, open or closed.
export const recentPullRequests = async (github: Octokit, repo: string): Promise<RecentPullRequest[]> =>
  (await github.rest.pulls.list({ ...split(repo), state: 'all', sort: 'updated', direction: 'desc', per_page: 100 })).data;

// One pull request's `mergeable_state`. Its answer embeds the repository, so its ETag rarely holds (#1139).
export const mergeableState = async (github: Octokit, repo: string, number: number): Promise<string> =>
  (await github.rest.pulls.get({ ...split(repo), pull_number: number })).data.mergeable_state;

export const pullRequestMerged = async (github: Octokit, repo: string, number: number): Promise<boolean> =>
  Boolean((await github.rest.pulls.get({ ...split(repo), pull_number: number })).data.merged_at);

export interface PullComment {
  id: number;
  body: string;
  createdAt: string;
  bot: boolean;
}

export const pullRequestComments = async (github: Octokit, repo: string, number: number): Promise<PullComment[]> =>
  (await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 })).data.map(({ id, body, created_at, user }) => ({
    id,
    body: body ?? '',
    createdAt: created_at,
    bot: user?.type === 'Bot',
  }));

export const commitDate = async (github: Octokit, repo: string, ref: string): Promise<string | undefined> =>
  (await github.rest.repos.getCommit({ ...split(repo), ref })).data.commit.committer?.date;

export interface HeadRun {
  status: string | null;
  conclusion: string | null;
  updatedAt: string;
}

// The newest run of `workflow` on a commit, any branch.
export const newestRunOn = async (github: Octokit, repo: string, workflow: string, sha: string): Promise<HeadRun | undefined> => {
  const { data } = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: workflow, head_sha: sha, per_page: 1 });
  const [run] = data.workflow_runs;
  return run && { status: run.status, conclusion: run.conclusion, updatedAt: run.updated_at };
};

export interface CheckVerdict {
  id?: number;
  conclusion: string | null;
  completedAt: string;
}

// The latest finished check run named `name` on a commit.
export const latestCheck = async (github: Octokit, repo: string, sha: string, name: string): Promise<CheckVerdict | undefined> => {
  const { data } = await github.rest.checks.listForRef({ ...split(repo), ref: sha, check_name: name, per_page: 100 });
  return data.check_runs
    .filter(check => check.name === name && check.completed_at !== null)
    .map(({ id, conclusion, completed_at }) => ({ id, conclusion, completedAt: completed_at ?? '' }))
    .toSorted((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt))
    .at(-1);
};

// What "Main is green" says when it refuses a run-ci pull request that changes the test harness, before it dispatches
// that pull request's tests run (.github/scripts/main-is-green.mjs, #1718).
export const HARNESS_REFUSAL = 'changes what its own run tests';

// The gate's harness refusal, from the annotation its failed check run left (#1794).
export const harnessRefusal = async (github: Octokit, repo: string, checkRunId: number): Promise<string | undefined> => {
  const { data } = await github.rest.checks.listAnnotations({ ...split(repo), check_run_id: checkRunId, per_page: 100 });
  return data.map(({ message }) => message ?? '').find(message => message.includes(HARNESS_REFUSAL));
};

export interface PullRequestBody {
  number: number;
  url: string;
  title: string;
  body: string;
  bodyHtml: string | null;
}

// GitHub's own HTML, when it sends it, signs the URLs of private attachments, so a browser loads them without a token.
export const pullRequestBody = async (github: Octokit, repo: string, number: number): Promise<PullRequestBody> => {
  const { data } = await github.rest.pulls.get({ ...split(repo), pull_number: number, mediaType: { format: 'full' } });
  const html = (data as { body_html?: unknown }).body_html;
  return { number, url: data.html_url, title: data.title, body: data.body ?? '', bodyHtml: typeof html === 'string' ? html : null };
};
