import type { Octokit } from '@octokit/rest';
import { type Detail, PER_PAGE, pullRequest } from './pull-request-watchers.js';

export interface PullRequest {
  number: number;
  nodeId: string;
  title: string;
  url: string;
  draft: boolean;
  author: string;
  head: string;
  base: string;
}

export interface ClosedPullRequest extends PullRequest {
  merged: boolean;
}

export interface ReviewedPullRequest extends PullRequest {
  review: { id: number; state: string; author: string };
}

export interface CheckedPullRequest extends PullRequest {
  checkSuite: { id: number; conclusion: string | null; headSha: string };
}

const enableAutoMergeMutation = `
mutation EnableAutoMerge($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod!) {
  enablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId, mergeMethod: $mergeMethod }) {
    pullRequest { number }
  }
}`;

const mergeMutation = `
mutation MergePullRequest($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $pullRequestId, mergeMethod: $mergeMethod }) {
    pullRequest { number }
  }
}`;

export type AutoMerge = 'enabled' | 'draft' | 'already-enabled' | 'merged';

// GitHub refuses auto-merge on drafts, so a draft is skipped rather than sent.
// It also refuses a pull request that can merge now ("clean status", or "unstable status" with optional checks failing),
// so that one is merged, as `gh pr merge --auto` does (#1375).
export const enableAutoMerge = async (github: Octokit, { nodeId, draft }: Pick<PullRequest, 'nodeId' | 'draft'>): Promise<AutoMerge> => {
  if (draft) {
    return 'draft';
  }
  const variables = { pullRequestId: nodeId, mergeMethod: 'MERGE' };
  try {
    await github.graphql(enableAutoMergeMutation, variables);
    return 'enabled';
  } catch (error) {
    const { message } = error as Error;
    if (/already/i.test(message)) {
      return 'already-enabled';
    }
    if (!/(?:clean|unstable) status/i.test(message)) {
      throw error;
    }
  }
  await github.graphql(mergeMutation, variables);
  return 'merged';
};

const disableAutoMergeMutation = `
mutation DisableAutoMerge($pullRequestId: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) {
    pullRequest { number }
  }
}`;

export const disableAutoMerge = async (github: Octokit, { nodeId }: Pick<PullRequest, 'nodeId'>) => {
  await github.graphql(disableAutoMergeMutation, { pullRequestId: nodeId });
};

// Each open pull request's head branch and commit, drafts included.
export const openHeads = async (github: Octokit, repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  const { data } = await github.rest.pulls.list({ owner, repo: name, state: 'open', per_page: PER_PAGE });
  return data.map(({ number, head }) => ({ number, head: head.ref, headSha: head.sha }));
};

export interface ConflictedPullRequest extends PullRequest {
  headSha: string;
}

export interface Mergeability {
  conflicted: ConflictedPullRequest[];
  // GitHub has not computed these yet; a later read will tell.
  unknown: number[];
  open: number[];
  // Open drafts. Their mergeability is never read.
  drafts: number[];
}

// The open pull requests that are not drafts, read one by one because the list omits mergeability. ETags make unchanged ones free.
export const openMergeability = async (github: Octokit, repo: string): Promise<Mergeability> => {
  const [owner = '', name = ''] = repo.split('/');
  const { data } = await github.rest.pulls.list({ owner, repo: name, state: 'open', per_page: PER_PAGE });
  const result: Mergeability = { conflicted: [], unknown: [], open: [], drafts: [] };
  for (const { number, draft } of data) {
    if (draft) {
      result.drafts.push(number);
      continue;
    }
    result.open.push(number);
    const item = (await github.rest.pulls.get({ owner, repo: name, pull_number: number })).data as unknown as Detail;
    if (item.mergeable_state === 'dirty') {
      result.conflicted.push({ ...pullRequest(item), headSha: item.head.sha });
    }
    if (item.mergeable_state === 'unknown') {
      result.unknown.push(number);
    }
  }
  return result;
};

// The open pull requests and drafts, from the list alone: a pull request's own REST read embeds the repository, which
// every push changes, so it costs rate limit each time (#1139).
export const openPullRequestNumbers = async (github: Octokit, repo: string): Promise<{ open: number[]; drafts: number[] }> => {
  const [owner = '', name = ''] = repo.split('/');
  const { data } = await github.rest.pulls.list({ owner, repo: name, state: 'open', per_page: PER_PAGE });
  return { open: data.filter(({ draft }) => !draft).map(({ number }) => number), drafts: data.filter(({ draft }) => draft).map(({ number }) => number) };
};

interface MergeStateNode {
  number: number;
  mergeable: string;
  mergeStateStatus?: string;
}

const conflictsQuery = `
query Conflicts($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) { pullRequests(states: OPEN, first: 100) { nodes { number mergeable mergeStateStatus } } }
}`;

// The open pull requests that conflict with their base, and those GitHub blocks, in one query. A REST read per pull
// request costs rate limit each time: its answer embeds the repository, which every push to any branch changes, so its
// ETag never holds (#1139).
export const mergeStates = async (github: Octokit, repo: string): Promise<{ conflicting: Set<number>; blocked: Set<number> }> => {
  const [owner = '', name = ''] = repo.split('/');
  const result = await github.graphql<{ repository?: { pullRequests: { nodes: MergeStateNode[] } } } | undefined>(conflictsQuery, { owner, repo: name });
  const nodes = result?.repository?.pullRequests.nodes ?? [];
  const where = (keep: (node: MergeStateNode) => boolean) => new Set(nodes.filter(keep).map(({ number }) => number));
  return { conflicting: where(({ mergeable }) => mergeable === 'CONFLICTING'), blocked: where(({ mergeStateStatus }) => mergeStateStatus === 'BLOCKED') };
};
