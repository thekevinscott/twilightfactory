import type { Octokit } from "@octokit/rest";
import type { EmitterWebhookEvent, EmitterWebhookEventName } from "@octokit/webhooks";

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
  via: "webhook" | "poll";
}

// Handed to `poll` and to `webhook.changes`, so a webhook can fetch what its payload leaves out.
export interface PollContext {
  github: Octokit;
  repo: string;
  // Start of this watcher's last successful poll; null on the first.
  since: Date | null;
  // GET with ETag caching: an unchanged response comes back as 304, which costs no rate limit.
  get: <T>(route: string, params?: Record<string, unknown>) => Promise<T>;
  // Whether something listens to the event type, so a watcher can skip reads nobody needs.
  listens: (type: string) => boolean;
}

// How `GH` watches one family of events, by webhook and by poll. Internal: callers only subscribe with `GH.on`.
export interface Watcher<E extends EmitterWebhookEventName = EmitterWebhookEventName> {
  // The event types it fires.
  types: string[];
  webhook?: {
    event: E | E[];
    changes: (event: EmitterWebhookEvent<E>, context: PollContext) => Found[] | Promise<Found[]>;
  };
  poll?: (context: PollContext) => Promise<Found[]>;
  // Its events are current values a listener needs before it can act, so it polls at once when a type of it gains a
  // listener.
  immediate?: boolean;
}

export const defineWatcher = <E extends EmitterWebhookEventName>(watcher: Watcher<E>): Watcher<E> => watcher;

export type Handler<T = unknown> = (event: GitHubEvent<T>) => unknown;
