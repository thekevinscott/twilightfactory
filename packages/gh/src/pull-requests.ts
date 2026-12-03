import type { Octokit } from "@octokit/rest";
import { type Detail, PER_PAGE, pullRequest } from "./pull-request-watchers.js";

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

export type AutoMerge = "enabled" | "draft" | "already-enabled" | "merged";

// GitHub refuses auto-merge on drafts, so a draft is skipped rather than sent.
// It also refuses a pull request that can merge now ("clean status"), so that one is merged, as `gh pr merge --auto` does.
export const enableAutoMerge = async (
  github: Octokit,
  { nodeId, draft }: Pick<PullRequest, "nodeId" | "draft">,
): Promise<AutoMerge> => {
  if (draft) { return "draft"; }
  const variables = { pullRequestId: nodeId, mergeMethod: "MERGE" };
  try {
    await github.graphql(enableAutoMergeMutation, variables);
    return "enabled";
  } catch (error) {
    const { message } = error as Error;
    if (/already/i.test(message)) { return "already-enabled"; }
    if (!/clean status/i.test(message)) { throw error; }
  }
  await github.graphql(mergeMutation, variables);
  return "merged";
};

// Reconciled on every refresh rather than on open, so a pull request opened while tf was down gets it too.
export const autoMergeOpen = async (github: Octokit, repo: string, onError: (number: number, error: unknown) => void): Promise<void> => {
  const { data } = await github.rest.pulls.list({ owner: repo.split("/")[0] ?? "", repo: repo.split("/")[1] ?? "", state: "open", per_page: 100 });
  for (const { number, node_id: nodeId, draft, auto_merge: autoMerge } of data) {
    if (draft || autoMerge) { continue; }
    await enableAutoMerge(github, { nodeId, draft: false }).catch((error: unknown) => onError(number, error));
  }
};

// Each open pull request's head branch and commit, drafts included.
export const openHeads = async (github: Octokit, repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  const { data } = await github.rest.pulls.list({ owner, repo: name, state: "open", per_page: PER_PAGE });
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
  const [owner = "", name = ""] = repo.split("/");
  const { data } = await github.rest.pulls.list({ owner, repo: name, state: "open", per_page: PER_PAGE });
  const result: Mergeability = { conflicted: [], unknown: [], open: [], drafts: [] };
  for (const { number, draft } of data) {
    if (draft) {
      result.drafts.push(number);
      continue;
    }
    result.open.push(number);
    const item = (await github.rest.pulls.get({ owner, repo: name, pull_number: number })).data as unknown as Detail;
    if (item.mergeable_state === "dirty") { result.conflicted.push({ ...pullRequest(item), headSha: item.head.sha }); }
    if (item.mergeable_state === "unknown") { result.unknown.push(number); }
  }
  return result;
};
