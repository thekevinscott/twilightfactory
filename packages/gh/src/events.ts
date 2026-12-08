import type { Octokit } from '@octokit/rest';
import type { EmitterWebhookEvent, EmitterWebhookEventName } from '@octokit/webhooks';

// `key` must come from the resource itself (id plus updated_at, say), so webhook and poll agree on it.
export interface Change<T = unknown> {
  key: string;
  data: T;
}

// A change and the event type it fires.
export interface Found<T = unknown> extends Change<T> {
  type: string;
}

export interface GitHubEvent<T = unknown> extends Found<T> {
  via: 'webhook' | 'poll';
}

// Handed to `poll` and to `webhook.changes`, so a webhook can fetch what its payload leaves out.
export interface PollContext {
  github: Octokit;
  repo: string;
  // Start of this watcher's last successful poll; null on the first.
  since: Date | null;
  // GET with ETag caching: an unchanged response comes back as 304, which costs no rate limit.
  get: <T>(route: string, params?: Record<string, unknown>) => Promise<T>;
  // Reads again while `settled` is false, for data GitHub computes late. `GH` owns the attempts and the wait between
  // them; a poll reads once, since the next poll reads again.
  settle: <T>(read: () => Promise<T>, settled: (value: T) => boolean) => Promise<T>;
  // Whether something listens to the event type, so a watcher can skip reads nobody needs.
  listens: (type: string) => boolean;
  // Whether the pull request's event stream is connected, so its events arrive without a poll.
  streamed: (pullRequest: number) => boolean;
  // A poll run early because a type gained a listener; the regular poll still follows on its own time.
  catchUp?: boolean;
}

// How `GH` watches one or more event types that share a read: the webhook that carries them, how to read its
// changes, and how to poll for them. `GH` owns all of the timing (intervals, backoff, retries),
// so a watcher never sleeps or retries itself. Internal: callers only subscribe with `GH.on`.
export interface Watcher<E extends EmitterWebhookEventName = EmitterWebhookEventName> {
  // The event types it fires.
  types: string[];
  // Default ms between polls. `GHOptions.intervals` overrides it; without either, `GHOptions.interval` applies.
  interval?: number;
  webhook?: {
    event: E | E[];
    changes: (event: EmitterWebhookEvent<E>, context: PollContext) => Found[] | Promise<Found[]>;
  };
  poll?: (context: PollContext) => Promise<Found[]>;
}

// The one way to define an event `gh.on` supports. Register the factory in `definitions.ts` and list its types in the
// README.
export const defineWatcher = <E extends EmitterWebhookEventName>(watcher: Watcher<E>): Watcher<E> => watcher;

export type Handler<T = unknown> = (event: GitHubEvent<T>) => unknown;
