import type { Octokit } from "@octokit/rest";
import { Webhooks } from "@octokit/webhooks";
import { LRUCache } from "lru-cache";
import PQueue from "p-queue";
import type { Found, GitHubEvent, Handler, PollContext, Watcher } from "./events.js";
import { type ConflictOptions, conflictWatcher, pullRequestWatcher } from "./pull-request-watchers.js";
import type { ClosedPullRequest, ConflictedPullRequest, PullRequest } from "./pull-requests.js";

// What each event type carries. A family (`pull_request`) gets every event of its types.
export interface GHEvents {
  pull_request: PullRequest | ClosedPullRequest | ConflictedPullRequest;
  "pull_request.opened": PullRequest;
  "pull_request.edited": PullRequest;
  "pull_request.closed": ClosedPullRequest;
  "pull_request.conflicted": ConflictedPullRequest;
}

export interface GHOptions extends ConflictOptions {
  github: Octokit;
  repo: string;
  // Checks webhook signatures; without it `receive` rejects and events come from polls only.
  secret?: string;
  // Between polls of a watched family, in ms; the first poll waits one interval.
  interval?: number;
  // Event keys kept for dedupe.
  remember?: number;
  onError?: (error: unknown, event?: GitHubEvent) => void;
}

interface Watch {
  watcher: Watcher;
  since: Date | null;
  timer?: NodeJS.Timeout;
  polling?: Promise<void>;
}

// `pull_request.opened` is heard by `pull_request.opened` and `pull_request`.
const listenersOf = (type: string) => type.split(".").map((_, index, parts) => parts.slice(0, index + 1).join("."));

const covers = (listened: string, type: string) => type === listened || type.startsWith(`${listened}.`);

// GitHub's changes as events. Each family is watched (polled, and fed by webhooks) only while something listens to
// it. Webhooks and polls feed one queue, one handler at a time in arrival order, and an event fires once per type and
// key, so a webhook that never arrives is caught by the next poll.
export class GH {
  readonly #github: Octokit;
  readonly #repo: string;
  readonly #interval: number;
  readonly #onError: NonNullable<GHOptions["onError"]>;
  readonly #handlers = new Map<string, Handler[]>();
  readonly #seen: LRUCache<string, true>;
  readonly #queue = new PQueue({ concurrency: 1 });
  readonly #webhooks: Webhooks | undefined;
  readonly #pending = new Set<Promise<void>>();
  readonly #watches: Watch[];
  #stopped = false;

  constructor({
    github,
    repo,
    secret,
    interval = 60_000,
    remember = 10_000,
    retries,
    delay,
    // biome-ignore lint/suspicious/noConsole: the default for callers that pass no onError
    onError = error => console.error(error),
  }: GHOptions) {
    this.#github = github;
    this.#repo = repo;
    this.#interval = interval;
    this.#onError = onError;
    this.#seen = new LRUCache({ max: remember });
    this.#webhooks = secret ? new Webhooks({ secret }) : undefined;
    this.#watches = [pullRequestWatcher(), conflictWatcher({ retries, delay })].map(watcher => ({ watcher: watcher as Watcher, since: null }));
    for (const watch of this.#watches) { this.#hook(watch); }
  }

  // Starts watching the family on the first listener. Returns the unsubscribe.
  on<K extends keyof GHEvents>(type: K, handler: Handler<GHEvents[K]>): () => void {
    this.#handlers.set(type, [...(this.#handlers.get(type) ?? []), handler as Handler]);
    for (const watch of this.#watches) {
      if (watch.timer === undefined && watch.polling === undefined && this.#listened(watch)) { this.#schedule(watch); }
    }
    return () => {
      this.#handlers.set(type, (this.#handlers.get(type) ?? []).filter(other => other !== handler));
      for (const watch of this.#watches) {
        if (this.#listened(watch)) { continue; }
        clearTimeout(watch.timer);
        watch.timer = undefined;
        watch.since = null;
      }
    };
  }

  // Takes one webhook delivery. Rejects when the signature does not match `secret`, or when there is no `secret`.
  async receive(delivery: { id: string; name: string; payload: string; signature: string }): Promise<void> {
    if (!this.#webhooks) { throw new Error("receive needs a webhook secret"); }
    await this.#webhooks.verifyAndReceive(delivery);
  }

  // Resolves once the polls and webhooks under way have been handled.
  async idle(): Promise<void> {
    await Promise.all([...this.#watches.map(watch => watch.polling), ...this.#pending]);
    await this.#queue.onIdle();
  }

  // Stops polling and drains the queue.
  async stop(): Promise<void> {
    this.#stopped = true;
    for (const watch of this.#watches) { clearTimeout(watch.timer); }
    await this.idle();
  }

  #listened(watch: Watch) {
    return [...this.#handlers].some(([type, handlers]) => handlers.length > 0 && watch.watcher.types.some(own => covers(type, own)));
  }

  #context(watch: Watch): PollContext {
    return { github: this.#github, repo: this.#repo, since: watch.since, get: this.#get };
  }

  readonly #get = <T>(route: string, params: Record<string, unknown> = {}): Promise<T> => {
    const [owner = "", name = ""] = this.#repo.split("/");
    // The client sends the last ETag back, so an unchanged answer is a 304 that costs no rate limit.
    return this.#github.request(route, { owner, repo: name, ...params }).then(response => response.data as T);
  };

  #enqueue(via: GitHubEvent["via"], found: Found[]) {
    for (const change of found) {
      const id = `${change.type}:${change.key}`;
      if (this.#seen.has(id)) { continue; }
      this.#seen.set(id, true);
      const event: GitHubEvent = { ...change, via };
      void this.#queue.add(async () => {
        const handlers = listenersOf(event.type).flatMap(type => this.#handlers.get(type) ?? []);
        for (const handler of handlers) {
          try {
            await handler(event);
          } catch (error) {
            this.#onError(error, event);
          }
        }
      });
    }
  }

  // An async `changes` is not awaited, so the delivery is acknowledged before its fetches finish; `idle` waits for them.
  #hook(watch: Watch) {
    const { webhook } = watch.watcher;
    if (!(this.#webhooks && webhook)) { return; }
    this.#webhooks.on(webhook.event, delivery => {
      if (this.#stopped || !this.#listened(watch)) { return; }
      const result = webhook.changes(delivery, this.#context(watch));
      if (Array.isArray(result)) {
        this.#enqueue("webhook", result);
        return;
      }
      const work = result.then(
        found => this.#enqueue("webhook", found),
        error => this.#onError(error),
      );
      this.#pending.add(work);
      void work.finally(() => this.#pending.delete(work));
    });
  }

  #schedule(watch: Watch) {
    const { poll } = watch.watcher;
    if (this.#stopped || !poll) { return; }
    watch.timer = setTimeout(() => {
      watch.timer = undefined;
      watch.polling = (async () => {
        const started = new Date();
        try {
          this.#enqueue("poll", await poll(this.#context(watch)));
          watch.since = started;
        } catch (error) {
          this.#onError(error);
        }
      })().finally(() => {
        watch.polling = undefined;
        if (this.#listened(watch)) { this.#schedule(watch); }
      });
    }, this.#interval);
  }
}
