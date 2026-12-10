import type { Octokit } from '@octokit/rest';
import { PR_WORKFLOW } from './index.js';
import { enableAutoMerge } from './pull-requests.js';

// What tf's subagents ask of GitHub, so their calls go through tf's pooled client rather than the gh CLI.

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

const FAILED = new Set(['failure', 'timed_out', 'cancelled']);
const TIMESTAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes from job logs.
const ANSI = /\x1b\[[0-9;]*m/g;
// A failed test run can log far more than a model should read; its end holds the summary.
const LOG_LINES = 400;

const failedSection = (log: string, step: string, limit: number) => {
  const lines = log.split('\n').map(line => line.replace(TIMESTAMP, '').replace(ANSI, ''));
  const start = Math.max(0, lines.indexOf(`##[group]${step}`));
  return lines.slice(start).slice(-limit).join('\n');
};

// Like `gh run view --log-failed`: each failed job's log from its failed step on, its last `lines` lines.
export const failedRunLogs = async (github: Octokit, repo: string, runId: number, { lines = LOG_LINES } = {}): Promise<string> => {
  const { data } = await github.rest.actions.listJobsForWorkflowRun({ ...split(repo), run_id: runId, filter: 'latest', per_page: 100 });
  const failed = data.jobs.filter(job => job.conclusion !== null && FAILED.has(job.conclusion));
  if (failed.length === 0) {
    return `No failed jobs in run ${runId}.`;
  }
  const logs = await Promise.all(
    failed.map(async job => {
      const step = job.steps?.find(({ conclusion }) => conclusion !== null && FAILED.has(conclusion))?.name ?? 'unknown';
      const { data: log } = await github.rest.actions.downloadJobLogsForWorkflowRun({ ...split(repo), job_id: job.id });
      return `## ${job.name}: failed in step ${step}\n${failedSection(String(log), step, lines)}`;
    }),
  );
  return logs.join('\n\n');
};

export const pullRequestView = async (github: Octokit, repo: string, number: number): Promise<string> => {
  const { data: pr } = await github.rest.pulls.get({ ...split(repo), pull_number: number });
  const { data: comments } = await github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 });
  return [
    `#${pr.number} ${pr.title}`,
    `state: ${pr.merged ? 'merged' : pr.state}${pr.draft ? ' (draft)' : ''}`,
    `branch: ${pr.head.ref} -> ${pr.base.ref} at ${pr.head.sha}`,
    `url: ${pr.html_url}`,
    '',
    pr.body ?? '',
    ...comments.map(comment => `\n--- ${comment.user?.login ?? ''} at ${comment.created_at}\n${comment.body ?? ''}`),
  ].join('\n');
};

export const pullRequestDiff = async (github: Octokit, repo: string, number: number): Promise<string> => {
  const { data } = await github.rest.pulls.get({ ...split(repo), pull_number: number, mediaType: { format: 'diff' } });
  return String(data);
};

const repositoryIdQuery = 'query RepositoryId($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { id } }';

const createMutation = `mutation PullRequestCreate($input: CreatePullRequestInput!) {
  createPullRequest(input: $input) { pullRequest { url } }
}`;

export interface NewPullRequest {
  head: string;
  base: string;
  title: string;
  body: string;
}

export const createPullRequest = async (github: Octokit, repo: string, pr: NewPullRequest): Promise<string> => {
  const { repository } = await github.graphql<{ repository: { id: string } }>(repositoryIdQuery, split(repo));
  const input = { repositoryId: repository.id, headRefName: pr.head, baseRefName: pr.base, title: pr.title, body: pr.body, draft: false };
  const { createPullRequest: created } = await github.graphql<{ createPullRequest: { pullRequest: { url: string } } }>(createMutation, { input });
  return created.pullRequest.url;
};

export const openPullRequest = async (github: Octokit, repo: string, pr: NewPullRequest): Promise<{ url: string; nodeId: string }> => {
  const { data } = await github.rest.pulls.create({ ...split(repo), ...pr });
  return { url: data.html_url, nodeId: data.node_id };
};

export const updatePullRequestBody = async (github: Octokit, repo: string, number: number, body: string) => {
  await github.rest.pulls.update({ ...split(repo), pull_number: number, body });
};

export const autoMerge = async (github: Octokit, repo: string, number: number) => {
  const { data } = await github.rest.pulls.get({ ...split(repo), pull_number: number });
  return enableAutoMerge(github, { nodeId: data.node_id, draft: data.draft ?? false });
};

// Agents check their branches with pr-tests; only tf dispatches runs on main.
export const dispatchPullRequestTests = async (github: Octokit, repo: string, branch: string): Promise<void> => {
  if (branch === 'main') {
    throw new Error(`only tf dispatches runs on main; dispatch ${PR_WORKFLOW} on your own branch`);
  }
  await github.rest.actions.createWorkflowDispatch({ ...split(repo), workflow_id: PR_WORKFLOW, ref: branch });
};

// Only asks: nothing waits on the review (#2774).
export const requestReview = async (github: Octokit, repo: string, number: number, reviewers: string[]) => {
  await github.rest.pulls.requestReviewers({ ...split(repo), pull_number: number, reviewers });
};
