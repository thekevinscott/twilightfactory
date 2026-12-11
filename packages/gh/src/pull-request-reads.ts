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

export interface PullRequestSpan {
  number: number;
  head: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
}

// Every pull request updated at or after `since`, newest update first. The first page is recentPullRequests' URL, so
// they share one ETag.
export const pullRequestsUpdatedSince = async (github: Octokit, repo: string, since: string): Promise<PullRequestSpan[]> => {
  const spans: PullRequestSpan[] = [];
  for (let page = 1; ; page += 1) {
    const { data } = await github.rest.pulls.list({
      ...split(repo),
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: 100,
      ...(page > 1 ? { page } : {}),
    });
    for (const item of data) {
      if (item.updated_at >= since) {
        spans.push({
          number: item.number,
          head: item.head.ref,
          createdAt: item.created_at,
          updatedAt: item.updated_at,
          closedAt: item.closed_at,
          mergedAt: item.merged_at,
        });
      }
    }
    if (data.length < 100 || (data.at(-1)?.updated_at ?? '') < since) {
      return spans;
    }
  }
};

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
