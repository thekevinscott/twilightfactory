import { createHash } from "node:crypto";
import type { Found, PollContext } from "./events.js";
import { defineWatcher } from "./events.js";
import type { CheckedPullRequest, ClosedPullRequest, ConflictedPullRequest, PullRequest, ReviewedPullRequest } from "./pull-requests.js";

// The fields both a webhook payload and a list item carry.
export interface Item {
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

export interface Detail extends Item {
  head: { ref: string; sha: string };
  mergeable_state: string;
}

export const PER_PAGE = 100;
// Slack for clock skew between this machine and GitHub, which stamps whole seconds. Dedupe absorbs the overlap.
const SKEW = 60_000;
const CATCH_UP = 10 * 60_000;

export const pullRequest = (item: Item): PullRequest => ({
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

const opened = (item: Item): Found<PullRequest> => ({ type: "pull_request.opened", key: `${item.number}`, data: pullRequest(item) });
const closing = (item: Item): Found<ClosedPullRequest> => ({ type: "pull_request.closed", key: `${item.number}:${item.closed_at}`, data: closed(item) });
// An edit leaves no timestamp of its own (updated_at moves on any activity), so the key is the edited content.
const editedKey = (item: Item) =>
  `${item.number}:${createHash("sha1").update(JSON.stringify([item.title, item.body, item.base.ref])).digest("hex").slice(0, 12)}`;
const edited = (item: Item): Found<PullRequest> => ({ type: "pull_request.edited", key: editedKey(item), data: pullRequest(item) });

const after = (time: string | null, since: Date) => time !== null && Date.parse(time) >= since.getTime() - SKEW;

const changed = (item: Item, since: Date, edit: boolean): Found[] => [
  ...(after(item.created_at, since) ? [opened(item)] : []),
  ...(edit ? [edited(item)] : []),
  ...(after(item.closed_at, since) ? [closing(item)] : []),
];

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

// Opened, edited and closed from one read of the pull request list per poll.
// The first poll fires each open pull request it reads as opened, so a new listener gets the current list. Dedupe lives
// in memory, so a restart fires them again; closes and edits made while nothing was watching are missed.
// A poll sees an edit as a change in title, body or base since the last poll, so it keeps the last content it saw.
export const pullRequestWatcher = () => {
  const last = new Map<number, string>();
  return defineWatcher({
    types: ["pull_request.opened", "pull_request.edited", "pull_request.closed"],
    webhook: {
      event: ["pull_request.opened", "pull_request.edited", "pull_request.closed"],
      changes: ({ payload }) => {
        if (payload.action === "opened") { return [opened(payload.pull_request)]; }
        if (payload.action === "edited") { return [edited(payload.pull_request)]; }
        return [closing(payload.pull_request)];
      },
    },
    poll: async context => {
      const { since } = context;
      if (since === null) { last.clear(); }
      const items = await recent(context, since);
      return items.flatMap(item => {
        const key = editedKey(item);
        const previous = last.get(item.number);
        last.set(item.number, key);
        if (since === null) { return item.closed_at === null ? [opened(item)] : []; }
        return changed(item, since, previous !== undefined && previous !== key);
      });
    },
  });
};

// The list endpoint and webhook payloads omit mergeability, so each candidate is fetched; ETags make unchanged ones free.
// Keyed by head, so a pull request fires once per push and an agent working on it is not started again.
// No event says a pull request became conflicted: a push to the default branch or a merge can conflict any open one,
// a push to a pull request that one. Mergeability reads `unknown` until GitHub computes it, so it is read until settled.
export const conflictWatcher = () => {
  const lastRead = new Map<number, number>();
  const check = async ({ get, settle }: PollContext, number: number): Promise<Found<ConflictedPullRequest>[]> => {
    lastRead.set(number, Date.now());
    const item = await settle(
      () => get<Detail>("GET /repos/{owner}/{repo}/pulls/{pull_number}", { pull_number: number }),
      read => read.mergeable_state !== "unknown",
    );
    if (item.draft || item.mergeable_state !== "dirty") { return []; }
    return [{ type: "pull_request.conflicted", key: `${number}:${item.head.sha}`, data: { ...pullRequest(item), headSha: item.head.sha } }];
  };

  // A poll reads a streamed pull request only to catch what its stream missed: once, then every CATCH_UP.
  const due = (context: PollContext, number: number, polling: boolean) =>
    !(polling && context.streamed(number)) || Date.now() - (lastRead.get(number) ?? 0) >= CATCH_UP;

  const checkOpen = async (context: PollContext, polling = false) => {
    const open = await context.get<Item[]>("GET /repos/{owner}/{repo}/pulls", { state: "open", per_page: PER_PAGE });
    const found: Found<ConflictedPullRequest>[] = [];
    for (const { number, draft } of open) {
      if (!draft && due(context, number, polling)) { found.push(...(await check(context, number))); }
    }
    const numbers = new Set(open.map(({ number }) => number));
    for (const number of lastRead.keys()) {
      if (!numbers.has(number)) { lastRead.delete(number); }
    }
    return found;
  };

  return defineWatcher({
    types: ["pull_request.conflicted"],
    webhook: {
      event: ["push", "pull_request.closed", "pull_request.opened", "pull_request.synchronize", "pull_request.reopened"],
      changes: async (webhook, context) => {
        if (webhook.name === "push") {
          const { ref, repository } = webhook.payload;
          return ref === `refs/heads/${repository.default_branch}` ? checkOpen(context) : [];
        }
        const { action, pull_request } = webhook.payload;
        if (action === "closed") { return pull_request.merged ? checkOpen(context) : []; }
        if (pull_request.draft) { return []; }
        return check(context, pull_request.number);
      },
    },
    poll: context => checkOpen(context, true),
  });
};

// A submitted review and a completed check suite. No list read shows either cheaply, so they come only from webhooks
// and event streams; the pull request machine's own reads catch what they miss.
export const activityWatcher = () =>
  defineWatcher({
    types: ["pull_request.reviewed", "pull_request.checked"],
    webhook: {
      event: ["pull_request_review.submitted", "check_suite.completed"],
      changes: async (webhook, { get }) => {
        if (webhook.name === "pull_request_review") {
          const { review, pull_request } = webhook.payload;
          const reviewed: Found<ReviewedPullRequest> = {
            type: "pull_request.reviewed",
            key: `${pull_request.number}:${review.id}`,
            data: { ...pullRequest(pull_request), review: { id: review.id, state: review.state, author: review.user?.login ?? "" } },
          };
          return [reviewed];
        }
        const { check_suite } = webhook.payload;
        const found: Found<CheckedPullRequest>[] = [];
        for (const { number } of check_suite.pull_requests) {
          const item = await get<Detail>("GET /repos/{owner}/{repo}/pulls/{pull_number}", { pull_number: number });
          found.push({
            type: "pull_request.checked",
            key: `${number}:${check_suite.id}:${check_suite.updated_at}`,
            data: { ...pullRequest(item), checkSuite: { id: check_suite.id, conclusion: check_suite.conclusion, headSha: check_suite.head_sha } },
          });
        }
        return found;
      },
    },
  });
