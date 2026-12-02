import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Found, PollContext } from "./events.js";
import { defineWatcher } from "./events.js";
import type { ClosedPullRequest, ConflictedPullRequest, PullRequest } from "./pull-requests.js";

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
// The first poll fires nothing. Dedupe lives in memory, so firing on it would replay every pull request on each
// restart; changes made while nothing was watching are missed instead.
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
        return since === null ? [] : changed(item, since, previous !== undefined && previous !== key);
      });
    },
  });
};

export interface ConflictOptions {
  // Reads after the first while GitHub still reports mergeability as `unknown`, and the wait between them.
  retries?: number;
  delay?: number;
}

// The list endpoint and webhook payloads omit mergeability, so each candidate is fetched; ETags make unchanged ones free.
// Keyed by head, so a pull request fires once per push and an agent working on it is not started again.
// No event says a pull request became conflicted: a push to the default branch or a merge can conflict any open one,
// a push to a pull request that one. Mergeability reads `unknown` until GitHub computes it, so a webhook reads again.
export const conflictWatcher = ({ retries = 5, delay = 2000 }: ConflictOptions = {}) => {
  const check = async ({ get }: PollContext, number: number, attempts: number): Promise<Found<ConflictedPullRequest>[]> => {
    let item = await get<Detail>("GET /repos/{owner}/{repo}/pulls/{pull_number}", { pull_number: number });
    for (let attempt = 0; item.mergeable_state === "unknown" && attempt < attempts; attempt += 1) {
      await sleep(delay);
      item = await get<Detail>("GET /repos/{owner}/{repo}/pulls/{pull_number}", { pull_number: number });
    }
    if (item.draft || item.mergeable_state !== "dirty") { return []; }
    return [{ type: "pull_request.conflicted", key: `${number}:${item.head.sha}`, data: { ...pullRequest(item), headSha: item.head.sha } }];
  };

  const checkOpen = async (context: PollContext, attempts: number) => {
    const open = await context.get<Item[]>("GET /repos/{owner}/{repo}/pulls", { state: "open", per_page: PER_PAGE });
    const found: Found<ConflictedPullRequest>[] = [];
    for (const { number, draft } of open) {
      if (!draft) { found.push(...(await check(context, number, attempts))); }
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
          return ref === `refs/heads/${repository.default_branch}` ? checkOpen(context, retries) : [];
        }
        const { action, pull_request } = webhook.payload;
        if (action === "closed") { return pull_request.merged ? checkOpen(context, retries) : []; }
        if (pull_request.draft) { return []; }
        return check(context, pull_request.number, retries);
      },
    },
    // The next poll reads an `unknown` pull request again, so a poll does not wait on it.
    poll: context => checkOpen(context, 0),
  });
};
