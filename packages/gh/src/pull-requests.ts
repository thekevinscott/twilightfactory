import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Octokit } from "@octokit/rest";
import { type Change, defineSource, type PollContext } from "./events.js";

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

// The fields both a webhook payload and a list item carry.
interface Item {
  number: number;
  node_id: string;
  title: string;
  body: string | null;
  html_url: string;
  draft?: boolean;
  user: { login: string } | null;
  head: { ref: string };
  base: { ref: string };
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  merged_at: string | null;
}

const PER_PAGE = 100;
// Slack for clock skew between this machine and GitHub, which stamps whole seconds. Dedupe absorbs the overlap.
const SKEW = 60_000;

const pullRequest = (item: Item): PullRequest => ({
  number: item.number,
  nodeId: item.node_id,
  title: item.title,
  url: item.html_url,
  draft: item.draft ?? false,
  author: item.user?.login ?? "",
  head: item.head.ref,
  base: item.base.ref,
});

const closed = (item: Item): ClosedPullRequest => ({ ...pullRequest(item), merged: item.merged_at !== null });

const openedKey = (item: Item) => `${item.number}`;
const closedKey = (item: Item) => `${item.number}:${item.closed_at}`;
// An edit leaves no timestamp of its own (updated_at moves on any activity), so the key is the edited content.
const editedKey = (item: Item) =>
  `${item.number}:${createHash("sha1").update(JSON.stringify([item.title, item.body, item.base.ref])).digest("hex").slice(0, 12)}`;

const after = (time: string | null, since: Date) => time !== null && Date.parse(time) >= since.getTime() - SKEW;

// Newest-updated first; stops at the first page that reaches back past `since`, or after one page with no `since`.
const recent = async ({ get }: PollContext, since: Date | null): Promise<Item[]> => {
  const items: Item[] = [];
  for (let page = 1; ; page += 1) {
    const batch = await get<Item[]>("GET /repos/{owner}/{repo}/pulls", {
      state: "all",
      sort: "updated",
      direction: "desc",
      per_page: PER_PAGE,
      page,
    });
    items.push(...batch);
    if (since === null || batch.length < PER_PAGE || !after(batch.at(-1)!.updated_at, since)) { return items; }
  }
};

// The first poll after a start fires nothing. Dedupe lives in memory, so firing on it would replay every
// pull request on each restart; changes made while nothing was running are missed instead.

export const pullRequestOpened = () =>
  defineSource({
    type: "pull_request.opened",
    webhook: {
      event: "pull_request.opened",
      changes: ({ payload }) => [{ key: openedKey(payload.pull_request), data: pullRequest(payload.pull_request) }],
    },
    poll: async context => {
      const { since } = context;
      if (since === null) { return []; }
      return (await recent(context, since))
        .filter(item => after(item.created_at, since))
        .map(item => ({ key: openedKey(item), data: pullRequest(item) }));
    },
  });

export const pullRequestClosed = () =>
  defineSource({
    type: "pull_request.closed",
    webhook: {
      event: "pull_request.closed",
      changes: ({ payload }) => [{ key: closedKey(payload.pull_request), data: closed(payload.pull_request) }],
    },
    poll: async context => {
      const { since } = context;
      if (since === null) { return []; }
      return (await recent(context, since))
        .filter(item => after(item.closed_at, since))
        .map(item => ({ key: closedKey(item), data: closed(item) }));
    },
  });

// A poll sees an edit as a change in title, body or base since the last poll, so it keeps the last content it saw.
export const pullRequestEdited = () => {
  const last = new Map<number, string>();
  return defineSource({
    type: "pull_request.edited",
    webhook: {
      event: "pull_request.edited",
      changes: ({ payload }) => [{ key: editedKey(payload.pull_request), data: pullRequest(payload.pull_request) }],
    },
    poll: async context => {
      const changes: Change<PullRequest>[] = [];
      const items = await recent(context, context.since);
      for (const item of items) {
        const key = editedKey(item);
        const previous = last.get(item.number);
        last.set(item.number, key);
        if (previous !== undefined && previous !== key) { changes.push({ key, data: pullRequest(item) }); }
      }
      return changes;
    },
  });
};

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

export interface ConflictedPullRequest extends PullRequest {
  headSha: string;
}

interface Detail extends Item {
  head: { ref: string; sha: string };
  mergeable_state: string;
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

export interface ConflictOptions {
  // Reads after the first while GitHub still reports mergeability as `unknown`, and the wait between them.
  retries?: number;
  delay?: number;
  // The open pull requests that conflict, and every open one that is not a draft, after each read of them.
  // Drafts are never read.
  onConflicting?: (numbers: number[], open: number[]) => void;
}

// The list endpoint and webhook payloads omit mergeability, so each candidate is fetched; ETags make unchanged ones free.
// Keyed by head, so a pull request fires once per push and an agent working on it is not started again.
// No event says a pull request became conflicted: a push to the default branch or a merge can conflict any open one,
// a push to a pull request that one. Mergeability reads `unknown` until GitHub computes it, so a webhook reads again.
export const pullRequestConflicted = ({ retries = 5, delay = 2000, onConflicting }: ConflictOptions = {}) => {
  // A pull request still `unknown` keeps what it last read as.
  const conflicting = new Set<number>();
  const reviewable = new Set<number>();
  const report = () => onConflicting?.([...conflicting], [...reviewable]);
  const check = async ({ get }: PollContext, number: number, attempts: number) => {
    let item = await get<Detail>("GET /repos/{owner}/{repo}/pulls/{pull_number}", { pull_number: number });
    for (let attempt = 0; item.mergeable_state === "unknown" && attempt < attempts; attempt += 1) {
      await sleep(delay);
      item = await get<Detail>("GET /repos/{owner}/{repo}/pulls/{pull_number}", { pull_number: number });
    }
    if (item.draft) { reviewable.delete(number); } else { reviewable.add(number); }
    const dirty = !item.draft && item.mergeable_state === "dirty";
    if (dirty) {
      conflicting.add(number);
    } else if (item.mergeable_state !== "unknown") {
      conflicting.delete(number);
    }
    if (!dirty) {
      return [];
    }
    return [{ key: `${number}:${item.head.sha}`, data: { ...pullRequest(item), headSha: item.head.sha } }];
  };

  const checkOpen = async (context: PollContext, attempts: number) => {
    const open = await context.get<Item[]>("GET /repos/{owner}/{repo}/pulls", { state: "open", per_page: PER_PAGE });
    const changes: Change<ConflictedPullRequest>[] = [];
    for (const { number, draft } of open) {
      if (!draft) {
        changes.push(...(await check(context, number, attempts)));
      }
    }
    reviewable.clear();
    for (const pr of open) {
      if (!pr.draft) { reviewable.add(pr.number); }
    }
    for (const number of conflicting) {
      if (!reviewable.has(number)) { conflicting.delete(number); }
    }
    report();
    return changes;
  };

  return defineSource({
    type: "pull_request.conflicted",
    webhook: {
      event: ["push", "pull_request.closed", "pull_request.opened", "pull_request.synchronize", "pull_request.reopened"],
      changes: async (webhook, context) => {
        if (webhook.name === "push") {
          const { ref, repository } = webhook.payload;
          return ref === `refs/heads/${repository.default_branch}` ? checkOpen(context, retries) : [];
        }
        const { action, pull_request } = webhook.payload;
        if (action === "closed") {
          if (pull_request.merged) { return checkOpen(context, retries); }
          reviewable.delete(pull_request.number);
          conflicting.delete(pull_request.number);
          report();
          return [];
        }
        if (pull_request.draft) { return []; }
        const changes = await check(context, pull_request.number, retries);
        report();
        return changes;
      },
    },
    // The next poll reads an `unknown` pull request again, so a poll does not wait on it.
    poll: context => checkOpen(context, 0),
  });
};
