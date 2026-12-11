import type { Octokit } from '@octokit/rest';
import { isRateLimit } from './client.js';
import { asEvent, outsideEvent } from './request-path.js';
import { eventStreams, type Streamed, type StreamedPullRequest } from './event-streams.js';
import type { Endpoint } from './subscriptions.js';

export type Id = string | number;

export interface Normalized<T = unknown> {
  byId: Record<string, T>;
  order: string[];
}

// `items` picks the list out of an answer that wraps it, such as the runs list's `workflow_runs`. Items are keyed by `id`.
export interface CachedEndpoint extends Endpoint {
  items?: (data: unknown) => unknown[];
}

export type Callback<T = unknown> = (state: Normalized<T>) => void;

const DEFAULT_INTERVAL = 60_000;

// The endpoint `on(event)` reads for each event, named as GitHub's webhooks name them.
export const presets = {
  pull_request: { route: '/repos/{owner}/{repo}/pulls', params: { state: 'open', per_page: 100 } },
  issues: { route: '/repos/{owner}/{repo}/issues', params: { state: 'open', per_page: 100 } },
  workflow_run: {
    route: '/repos/{owner}/{repo}/actions/runs',
    params: { per_page: 100 },
    items: (data: unknown) => (data as { workflow_runs: unknown[] }).workflow_runs,
  },
} satisfies Record<string, CachedEndpoint>;

export type PresetEvent = keyof typeof presets;

export interface EndpointCacheOptions {
  // Asked on each read, so a token that changes (a new sign-in) is picked up.
  github: () => Promise<Octokit>;
  repo: string | (() => Promise<string>);
  onError?: (error: unknown) => void;
  // Writes each open pull request's GitHub Event Stream (preview) into the `pull_request` cache while it has a
  // subscriber, through the gh CLI named by `gh`. See `event-streams.ts`.
  streams?: boolean;
  gh?: string;
}

interface Entry {
  endpoint: CachedEndpoint;
  callbacks: Map<Callback, number>;
  state?: Normalized;
  shown?: string;
  timer?: NodeJS.Timeout;
  reading?: Promise<unknown>;
}

const keyOf = ({ route, params = {} }: Endpoint) => JSON.stringify([route, params]);

const idOf = (item: unknown) => String((item as { id?: Id } | null)?.id);

const itemsOf = (endpoint: CachedEndpoint, data: unknown): unknown[] => {
  if (endpoint.items) {
    return endpoint.items(data);
  }
  return Array.isArray(data) ? data : [data];
};

const normalize = (endpoint: CachedEndpoint, data: unknown): Normalized => {
  const items = itemsOf(endpoint, data);
  const byId: Record<string, unknown> = {};
  const order: string[] = [];
  for (const item of items) {
    const id = idOf(item);
    if (!(id in byId)) {
      order.push(id);
    }
    byId[id] = item;
  }
  return { byId, order };
};

// Polls each subscribed endpoint into a cache of its own, one poll per endpoint however many subscribe. Knows nothing
// of what the endpoints mean.
export const endpointCache = ({ github, repo, onError = () => undefined, streams = false, gh = 'gh' }: EndpointCacheOptions) => {
  const entries = new Map<string, Entry>();
  const repoName = typeof repo === 'string' ? async () => repo : repo;

  const interval = (entry: Entry) => Math.min(...entry.callbacks.values());

  const set = (entry: Entry, state: Normalized) => {
    const shown = JSON.stringify(state);
    if (shown === entry.shown) {
      return;
    }
    entry.state = state;
    entry.shown = shown;
    // biome-ignore lint/nursery/noUselessSpread: a callback may unsubscribe while the loop runs
    for (const callback of [...entry.callbacks.keys()]) {
      outsideEvent(() => callback(state));
    }
  };

  const live = (entry: Entry) => entries.get(keyOf(entry.endpoint)) === entry;

  // Resolves to the read's error, if it failed. A failed read keeps the last answer.
  const read = (entry: Entry) => {
    entry.reading ??= (async () => {
      const [owner = '', name = ''] = (await repoName()).split('/');
      const client = await github();
      const response = await asEvent(() => client.request(`GET ${entry.endpoint.route}`, { owner, repo: name, ...entry.endpoint.params }), 'cache');
      if (live(entry)) {
        set(entry, normalize(entry.endpoint, response.data));
      }
    })()
      .then(
        () => undefined,
        (error: unknown) => {
          onError(error);
          return error;
        },
      )
      .finally(() => {
        entry.reading = undefined;
      });
    return entry.reading;
  };

  // After a rate limit, until its reset.
  const wait = (entry: Entry, error: unknown) => (isRateLimit(error) ? Math.max(interval(entry), error.reset.getTime() - Date.now()) : interval(entry));

  const poll = async (entry: Entry) => {
    clearTimeout(entry.timer);
    const error = await read(entry);
    if (!live(entry)) {
      return;
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void poll(entry), wait(entry, error));
  };

  const known = (endpoint: Endpoint) => {
    const entry = entries.get(keyOf(endpoint));
    return entry?.state ? entry : undefined;
  };

  // A pushed event (a webhook) adds or replaces an item in an endpoint gh has read. Before the first read it is
  // dropped: that read brings it.
  const write = (endpoint: Endpoint, item: { id: Id }) => {
    const entry = known(endpoint);
    if (!entry?.state) {
      return;
    }
    const id = idOf(item);
    const { byId, order } = entry.state;
    set(entry, { byId: { ...byId, [id]: item }, order: id in byId ? order : [...order, id] });
  };

  const remove = (endpoint: Endpoint, id: Id) => {
    const entry = known(endpoint);
    const key = String(id);
    if (!(entry?.state && key in entry.state.byId)) {
      return;
    }
    const { [key]: _, ...byId } = entry.state.byId;
    set(entry, { byId, order: entry.state.order.filter(other => other !== key) });
  };

  // The cache holds open pull requests, so a closed one leaves it.
  const streamed = ({ payload }: Streamed) => {
    const pull = payload.pull_request as (StreamedPullRequest & { id: Id }) | undefined;
    if (!pull) {
      return;
    }
    if (pull.state === 'closed') {
      remove(presets.pull_request, pull.id);
    } else {
      write(presets.pull_request, pull);
    }
  };

  const listening = streams ? eventStreams({ github, repo, gh, interval: DEFAULT_INTERVAL, deliver: streamed }) : undefined;

  const syncStreams = () => {
    if (entries.has(keyOf(presets.pull_request))) {
      listening?.start();
    } else {
      listening?.stop();
    }
  };

  // The first subscriber waits for gh's first read; a later one gets the cached copy at once. Each hears every change
  // after. The endpoint is polled at the shortest interval its subscribers ask for. Returns the unsubscribe.
  const subscribe = <T = unknown>(endpoint: CachedEndpoint, callback: Callback<T>, { interval: every }: { interval: number }) => {
    const key = keyOf(endpoint);
    const entry: Entry = entries.get(key) ?? { endpoint, callbacks: new Map() };
    entries.set(key, entry);
    const first = entry.callbacks.size === 0;
    const before = first ? Number.POSITIVE_INFINITY : interval(entry);
    const listener = callback as Callback;
    entry.callbacks.set(listener, Math.min(every, entry.callbacks.get(listener) ?? Number.POSITIVE_INFINITY));
    if (first) {
      void poll(entry);
    } else if (every < before && !entry.reading) {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => void poll(entry), every);
    }
    const { state } = entry;
    if (!first && state) {
      queueMicrotask(() => {
        if (entry.callbacks.has(listener)) {
          outsideEvent(() => listener(state));
        }
      });
    }
    syncStreams();
    return () => {
      entry.callbacks.delete(listener);
      if (entry.callbacks.size > 0 || !live(entry)) {
        return;
      }
      clearTimeout(entry.timer);
      entries.delete(key);
      syncStreams();
    };
  };

  return {
    subscribe,

    // `subscribe` to the event's endpoint, every minute unless `interval` says otherwise.
    on: <T = unknown>(event: PresetEvent, callback: Callback<T>, { interval: every = DEFAULT_INTERVAL }: { interval?: number } = {}) =>
      subscribe(presets[event], callback, { interval: every }),

    get: <T = unknown>(endpoint: Endpoint) => known(endpoint)?.state as Normalized<T> | undefined,

    write,

    remove,

    // Reads the endpoint now and restarts its poll.
    refresh: async (endpoint: Endpoint) => {
      const entry = entries.get(keyOf(endpoint));
      if (entry) {
        await poll(entry);
      }
    },

    stop: () => {
      for (const entry of entries.values()) {
        clearTimeout(entry.timer);
      }
      entries.clear();
      listening?.stop();
    },
  };
};

export type EndpointCache = ReturnType<typeof endpointCache>;
