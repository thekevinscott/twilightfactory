import { createHash } from "node:crypto";
import type { Octokit } from "@octokit/rest";

// A GET a machine reads as input. The params must be the ones the machine's own read sends, in the same order, so the
// poll and the read share one URL and so one ETag.
export interface Endpoint {
  route: string;
  params?: Record<string, unknown>;
}

const get = (path: string, params: Record<string, unknown> = {}): Endpoint => ({ route: `/repos/{owner}/{repo}${path}`, params });

// The inputs tf's machines read, as `packages/gh` reads them. Literals, not RED_LABEL and WORKFLOW: index.ts imports
// this file, so its constants are not set yet when this one runs.
export const openIssuesEndpoint = get("/issues", { state: "open", per_page: 100 });
export const redIssuesEndpoint = get("/issues", { labels: "red", state: "open", per_page: 100 });
export const openPullsEndpoint = get("/pulls", { state: "open", per_page: 100 });
export const recentPullsEndpoint = get("/pulls", { state: "all", sort: "updated", direction: "desc", per_page: 100 });
export const mainRunsEndpoint = get("/actions/workflows/{workflow_id}/runs", { workflow_id: "tests.yml", branch: "main", per_page: 100 });
export const headEndpoint = get("/commits/{ref}", { ref: "HEAD" });

// The repo webhooks that move an input above, and the routes each one moves. The open issue list holds pull requests too.
const ISSUES = "/repos/{owner}/{repo}/issues";
const PULLS = "/repos/{owner}/{repo}/pulls";
const RUNS = "/repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs";
const HEAD = "/repos/{owner}/{repo}/commits/{ref}";
export const webhookRoutes: Record<string, string[]> = {
  issues: [ISSUES],
  issue_comment: [ISSUES],
  pull_request: [PULLS, ISSUES],
  push: [HEAD, PULLS],
  workflow_run: [RUNS],
  check_suite: [RUNS],
};

export type Listener = () => void;

export interface SubscriptionsOptions {
  // Asked on each read, so a token that changes (a new sign-in) is picked up.
  github: () => Promise<Octokit>;
  repo: string | (() => Promise<string>);
  // Reads fail quietly by default: the machine's own read reports GitHub's errors, rate limits included.
  onError?: (error: unknown) => void;
}

interface Watched {
  endpoint: Endpoint;
  listeners: Map<Listener, number>;
  timer?: NodeJS.Timeout;
  reading?: Promise<void>;
  // The ETag, or a hash of the body when GitHub sends none; undefined until a read succeeds, and after one fails.
  seen?: string;
}

const keyOf = ({ route, params = {} }: Endpoint) => JSON.stringify([route, params]);

const fingerprint = (headers: Record<string, unknown>, data: unknown) =>
  typeof headers.etag === "string" ? headers.etag : createHash("sha256").update(JSON.stringify(data)).digest("hex");

// One poll per endpoint, however many machines watch it (#448). It decides nothing and stores no input: a change only
// tells each listener to rerun, and the machine reads its inputs fresh. With a pool per token in `client`, an unchanged
// answer is a 304, which costs no rate limit. A listener hears the first read and every read that differs from the one
// before; a failed read forgets the last answer, so the next good one is heard.
export const subscriptions = ({ github, repo, onError = () => undefined }: SubscriptionsOptions) => {
  const watched = new Map<string, Watched>();
  const repoName = typeof repo === "string" ? async () => repo : repo;

  const read = (entry: Watched): Promise<void> => {
    entry.reading ??= (async () => {
      try {
        const [owner = "", name = ""] = (await repoName()).split("/");
        const response = await (await github()).request(`GET ${entry.endpoint.route}`, { owner, repo: name, ...entry.endpoint.params });
        const next = fingerprint(response.headers, response.data);
        if (next === entry.seen) { return; }
        entry.seen = next;
        // biome-ignore lint/nursery/noUselessSpread: a listener may unsubscribe while the loop runs
        for (const listener of [...entry.listeners.keys()]) { listener(); }
      } catch (error) {
        entry.seen = undefined;
        onError(error);
      }
    })().finally(() => {
      entry.reading = undefined;
    });
    return entry.reading;
  };

  const schedule = (entry: Watched) => {
    clearTimeout(entry.timer);
    if (entry.listeners.size === 0) { return; }
    entry.timer = setTimeout(() => {
      void read(entry).then(() => {
        if (watched.get(keyOf(entry.endpoint)) === entry) { schedule(entry); }
      });
    }, Math.min(...entry.listeners.values()));
  };

  // A webhook says something under `route` changed: read every endpoint on it now and restart its poll.
  const ping = (route: string) => {
    for (const entry of watched.values()) {
      if (entry.endpoint.route !== route) { continue; }
      clearTimeout(entry.timer);
      void read(entry).then(() => {
        if (watched.get(keyOf(entry.endpoint)) === entry) { schedule(entry); }
      });
    }
  };

  return {
    // Polls the endpoint every `every` ms, or more often if another subscriber asks; the first poll waits one interval.
    // Returns the unsubscribe.
    subscribe: (endpoint: Endpoint, every: number, listener: Listener) => {
      const key = keyOf(endpoint);
      const entry: Watched = watched.get(key) ?? { endpoint, listeners: new Map() };
      watched.set(key, entry);
      const before = entry.listeners.size === 0 ? Number.POSITIVE_INFINITY : Math.min(...entry.listeners.values());
      entry.listeners.set(listener, Math.min(every, entry.listeners.get(listener) ?? Number.POSITIVE_INFINITY));
      if (every < before) { schedule(entry); }
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size > 0) { return; }
        clearTimeout(entry.timer);
        watched.delete(key);
      };
    },

    ping,

    // A repo webhook arrived: ping the routes it moves.
    deliver: (event: string) => {
      const routes = webhookRoutes[event] ?? [];
      for (const route of routes) { ping(route); }
    },

    stop: () => {
      for (const entry of watched.values()) { clearTimeout(entry.timer); }
      watched.clear();
    },
  };
};

export type Subscriptions = ReturnType<typeof subscriptions>;
