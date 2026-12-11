import { createHash } from 'node:crypto';
import { isRateLimit } from './client.js';
import type { Found, PollContext } from './events.js';
import { defineWatcher } from './events.js';
import type { CheckedPullRequest, ClosedPullRequest, ConflictedPullRequest, PullRequest, ReviewedPullRequest } from './pull-requests.js';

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

type ListItem = Item & { head: { ref: string; sha: string } };

export const PER_PAGE = 100;
// Slack for clock skew between this machine and GitHub, which stamps whole seconds. Dedupe absorbs the overlap.
const SKEW = 60_000;

export const pullRequest = (item: Item): PullRequest => ({
  number: item.number,
  nodeId: item.node_id,
  title: item.title,
  url: item.html_url,
  draft: item.draft ?? false,
  author: item.user?.login ?? '',
  head: item.head.ref,
  base: item.base.ref,
});

const closed = (item: Item): ClosedPullRequest => ({ ...pullRequest(item), merged: item.merged_at !== null });

const opened = (item: Item): Found<PullRequest> => ({ type: 'pull_request.opened', key: `${item.number}`, data: pullRequest(item) });
const closing = (item: Item): Found<ClosedPullRequest> => ({ type: 'pull_request.closed', key: `${item.number}:${item.closed_at}`, data: closed(item) });
// An edit leaves no timestamp of its own (updated_at moves on any activity), so the key is the edited content.
const editedKey = (item: Item) =>
  `${item.number}:${createHash('sha1')
    .update(JSON.stringify([item.title, item.body, item.base.ref]))
    .digest('hex')
    .slice(0, 12)}`;
const edited = (item: Item): Found<PullRequest> => ({ type: 'pull_request.edited', key: editedKey(item), data: pullRequest(item) });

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
    const batch = await get<Item[]>('GET /repos/{owner}/{repo}/pulls', {
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: PER_PAGE,
      page,
    });
    items.push(...batch);
    if (since === null || batch.length < PER_PAGE || !after(batch.at(-1)!.updated_at, since)) {
      return items;
    }
  }
};

// Opened, edited and closed from one read of the pull request list per poll.
// The first poll fires each open pull request it reads as opened, so a new listener gets the current list. Dedupe lives
// in memory, so a restart fires them again; closes and edits made while nothing was watching are missed.
// A poll sees an edit as a change in title, body or base since the last poll, so it keeps the last content it saw.
export const pullRequestWatcher = () => {
  const last = new Map<number, string>();
  return defineWatcher({
    types: ['pull_request.opened', 'pull_request.edited', 'pull_request.closed'],
    webhook: {
      event: ['pull_request.opened', 'pull_request.edited', 'pull_request.closed'],
      changes: ({ payload }) => {
        if (payload.action === 'opened') {
          return [opened(payload.pull_request)];
        }
        if (payload.action === 'edited') {
          return [edited(payload.pull_request)];
        }
        return [closing(payload.pull_request)];
      },
    },
    poll: async context => {
      const { since } = context;
      if (since === null) {
        last.clear();
      }
      const items = await recent(context, since);
      return items.flatMap(item => {
        const key = editedKey(item);
        const previous = last.get(item.number);
        last.set(item.number, key);
        if (since === null) {
          return item.closed_at === null ? [opened(item)] : [];
        }
        return changed(item, since, previous !== undefined && previous !== key);
      });
    },
  });
};

// A branch's live tip, or undefined when it can't be read. A rate limit is still an error. A pull request's base.sha is
// where GitHub last computed it against, which can lag the branch.
export const tip = async ({ get }: PollContext, branch: string): Promise<string | undefined> => {
  try {
    return (await get<{ object: { sha: string } }>('GET /repos/{owner}/{repo}/git/ref/heads/{branch}', { branch })).object.sha;
  } catch (error) {
    if (isRateLimit(error)) {
      throw error;
    }
    return undefined;
  }
};

// The list endpoint and webhook payloads omit mergeability, so a candidate is fetched, and that read always costs (#1139).
// Keyed by head, so a pull request fires once per push and an agent working on it is not started again.
// Mergeability changes only when the head or the base branch moves, so a poll reads a pull request only when either
// moved since its last settled read. Mergeability reads `unknown` until GitHub computes it, so it is read until settled.
export const conflictWatcher = () => {
  // Each pull request's head and base tip at its last settled read.
  const settled = new Map<number, string>();
  const check = async ({ get, settle }: PollContext, number: number, at?: string): Promise<Found<ConflictedPullRequest>[]> => {
    const item = await settle(
      () => get<Detail>('GET /repos/{owner}/{repo}/pulls/{pull_number}', { pull_number: number }),
      read => read.mergeable_state !== 'unknown',
    );
    if (at !== undefined && item.mergeable_state !== 'unknown') {
      settled.set(number, at);
    }
    if (item.draft || item.mergeable_state !== 'dirty') {
      return [];
    }
    return [{ type: 'pull_request.conflicted', key: `${number}:${item.head.sha}`, data: { ...pullRequest(item), headSha: item.head.sha } }];
  };

  // Each pull request's head and base tip, or undefined when its base tip can't be read. Such a base leaves its pull
  // requests due on every poll, as before (#1394).
  const positions = async (context: PollContext, open: ListItem[]) => {
    const refs = [...new Set(open.map(item => item.base.ref))];
    const tips = new Map<string, string | undefined>();
    for (const ref of refs) {
      tips.set(ref, await tip(context, ref));
    }
    return open.map(item => {
      const baseSha = tips.get(item.base.ref);
      return { number: item.number, at: baseSha === undefined ? undefined : `${item.head.sha}:${baseSha}` };
    });
  };

  const forget = (open: ListItem[]) => {
    const numbers = new Set(open.map(({ number }) => number));
    for (const number of settled.keys()) {
      if (!numbers.has(number)) {
        settled.delete(number);
      }
    }
  };

  const checkOpen = async (context: PollContext) => {
    if (context.since === null) {
      settled.clear();
    }
    const listed = await context.get<ListItem[]>('GET /repos/{owner}/{repo}/pulls', { state: 'open', per_page: PER_PAGE });
    const open = listed.filter(({ draft }) => !draft);
    const found: Found<ConflictedPullRequest>[] = [];
    const moved = (await positions(context, open)).filter(({ number, at }) => at === undefined || settled.get(number) !== at);
    for (const { number, at } of moved) {
      found.push(...(await check(context, number, at)));
    }
    forget(open);
    return found;
  };

  return defineWatcher({
    types: ['pull_request.conflicted'],
    webhook: {
      event: ['push', 'pull_request.closed', 'pull_request.opened', 'pull_request.synchronize', 'pull_request.reopened'],
      changes: async (webhook, context) => {
        if (webhook.name === 'push') {
          const { ref, repository } = webhook.payload;
          return ref === `refs/heads/${repository.default_branch}` ? checkOpen(context) : [];
        }
        const { action, pull_request } = webhook.payload;
        if (action === 'closed') {
          return pull_request.merged ? checkOpen(context) : [];
        }
        if (pull_request.draft) {
          return [];
        }
        return check(context, pull_request.number);
      },
    },
    poll: checkOpen,
  });
};

// A submitted review and a completed check suite. No list read shows either cheaply, so they come only from webhooks
// and event streams; the pull request machine's own reads catch what they miss.
export const activityWatcher = () =>
  defineWatcher({
    types: ['pull_request.reviewed', 'pull_request.checked'],
    webhook: {
      event: ['pull_request_review.submitted', 'check_suite.completed'],
      changes: async (webhook, { get }) => {
        if (webhook.name === 'pull_request_review') {
          const { review, pull_request } = webhook.payload;
          const reviewed: Found<ReviewedPullRequest> = {
            type: 'pull_request.reviewed',
            key: `${pull_request.number}:${review.id}`,
            data: { ...pullRequest(pull_request), review: { id: review.id, state: review.state, author: review.user?.login ?? '' } },
          };
          return [reviewed];
        }
        const { check_suite } = webhook.payload;
        const found: Found<CheckedPullRequest>[] = [];
        for (const { number } of check_suite.pull_requests) {
          const item = await get<Detail>('GET /repos/{owner}/{repo}/pulls/{pull_number}', { pull_number: number });
          found.push({
            type: 'pull_request.checked',
            key: `${number}:${check_suite.id}:${check_suite.updated_at}`,
            data: { ...pullRequest(item), checkSuite: { id: check_suite.id, conclusion: check_suite.conclusion, headSha: check_suite.head_sha } },
          });
        }
        return found;
      },
    },
  });
