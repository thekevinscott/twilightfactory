import type { Octokit } from "@octokit/rest";
import { type EmitterWebhookEvent, Webhooks } from "@octokit/webhooks";
import { LRUCache } from "lru-cache";
import PQueue from "p-queue";
import { setTimeout as sleep } from "node:timers/promises";
import { isRateLimit } from "./client.js";
import { asEvent, outsideEvent } from "./request-path.js";
import { definitions } from "./definitions.js";
import { eventStreams, type Streamed } from "./event-streams.js";
import type { Found, GitHubEvent, Handler, PollContext, Watcher } from "./events.js";
import type { GHEvents } from "./gh-events.js";

export type { GHEvents } from "./gh-events.js";
export { stream } from "./stream.js";

export interface GHOptions {
  github: Octokit;
  repo: string;
  // Checks webhook signatures; without it `receive` rejects and events come from polls only.
  secret?: string;
  // Default ms between polls, for events with no interval of their own. The first poll runs at once.
  interval?: number;
  // Ms between polls per event type or family. Types that share a read poll at the shortest interval set for any.
  intervals?: { [K in keyof GHEvents]?: number };
  // Longest wait after failed polls, which double the wait from the interval. A rate limit waits for its reset.
  maxBackoff?: number;
  // Reads after the first while data is unsettled (`PollContext.settle`), and the ms between them. Webhooks only.
  retries?: number;
  delay?: number;
  // Event keys kept for dedupe.
  remember?: number;
  onError?: (error: unknown, event?: GitHubEvent) => void;
  // Feeds pull request events from GitHub Event Streams (preview) through the webhook path, with no public endpoint.
  // Needs the gh CLI signed in to an account in the preview; otherwise the polls carry on alone.
  streams?: boolean;
  // The gh CLI that listens to the streams.
  gh?: string;
}

interface Watch {
  watcher: Watcher;
  interval: number;
  failures: number;
  since: Date | null;
  timer?: NodeJS.Timeout;
  polling?: Promise<void>;
  again?: boolean;
  // Set while the next poll only catches up on types that gained a listener; `due` keeps the regular poll's time.
  catchUp?: boolean;
  due?: number;
  // GitHub's X-Poll-Interval from this poll's reads, in ms: the least wait it asks for before the next.
  asked: number;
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
  readonly #maxBackoff: number;
  readonly #retries: number;
  readonly #delay: number;
  readonly #onError: NonNullable<GHOptions["onError"]>;
  readonly #handlers = new Map<string, Handler[]>();
  readonly #seen: LRUCache<string, true>;
  readonly #queue = new PQueue({ concurrency: 1 });
  readonly #webhooks: Webhooks | undefined;
  readonly #pending = new Set<Promise<void>>();
  readonly #watches: Watch[];
  readonly #streams: ReturnType<typeof eventStreams> | undefined;
  #stopped = false;

  constructor({
    github,
    repo,
    secret,
    interval = 60_000,
    intervals = {},
    maxBackoff = 15 * 60_000,
    remember = 10_000,
    retries = 5,
    delay = 2000,
    // biome-ignore lint/suspicious/noConsole: the default for callers that pass no onError
    onError = error => console.error(error),
    streams = false,
    gh = "gh",
  }: GHOptions) {
    this.#github = github;
    this.#repo = repo;
    this.#maxBackoff = maxBackoff;
    this.#retries = retries;
    this.#delay = delay;
    this.#onError = onError;
    this.#seen = new LRUCache({ max: remember });
    this.#webhooks = secret ? new Webhooks({ secret }) : undefined;
    this.#watches = definitions.map(define => {
      const watcher = define();
      const own = Object.entries(intervals).filter(([type]) => watcher.types.some(fired => covers(type, fired))).map(([, ms]) => ms);
      return { watcher, interval: own.length > 0 ? Math.min(...own) : (watcher.interval ?? interval), failures: 0, since: null, asked: 0 };
    });
    for (const watch of this.#watches) { this.#hook(watch); }
    this.#streams = streams ? eventStreams({ github, repo, gh, interval, deliver: streamed => this.#streamed(streamed) }) : undefined;
  }

  // Starts watching the family on the first listener, with a poll at once. Returns the unsubscribe.
  on<K extends keyof GHEvents>(type: K, handler: Handler<GHEvents[K]>): () => void {
    const heard = this.#watches.map(watch => watch.watcher.types.filter(own => this.#heard(own)).length);
    this.#handlers.set(type, [...(this.#handlers.get(type) ?? []), handler as Handler]);
    for (const [index, watch] of this.#watches.entries()) {
      if (!this.#listened(watch)) { continue; }
      if (watch.timer === undefined && watch.polling === undefined) {
        this.#schedule(watch, 0);
      } else if (watch.watcher.types.filter(own => this.#heard(own)).length > (heard[index] ?? 0)) {
        this.#pollSoon(watch);
      }
    }
    this.#syncStreams();
    return () => {
      this.#handlers.set(type, (this.#handlers.get(type) ?? []).filter(other => other !== handler));
      for (const watch of this.#watches) {
        if (this.#listened(watch)) { continue; }
        clearTimeout(watch.timer);
        watch.timer = undefined;
        watch.since = null;
        watch.failures = 0;
      }
      this.#syncStreams();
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
    this.#streams?.stop();
    await this.idle();
  }

  #heard(own: string) {
    return [...this.#handlers].some(([type, handlers]) => handlers.length > 0 && covers(type, own));
  }

  readonly #listened = (watch: Watch) => watch.watcher.types.some(own => this.#heard(own));

  // A poll under way read without the new listener's type, so another follows it at once. One about to start reads it.
  #pollSoon(watch: Watch) {
    if (watch.polling === undefined && (watch.due ?? 0) <= Date.now()) { return; }
    watch.catchUp = true;
    if (watch.polling !== undefined) {
      watch.again = true;
      return;
    }
    clearTimeout(watch.timer);
    this.#schedule(watch, 0);
  }

  #context(watch: Watch, via: GitHubEvent["via"]): PollContext {
    const attempts = via === "poll" ? 0 : this.#retries;
    const settle = async <T>(read: () => Promise<T>, settled: (value: T) => boolean): Promise<T> => {
      let value = await read();
      for (let attempt = 0; !settled(value) && attempt < attempts; attempt += 1) {
        await sleep(this.#delay);
        value = await read();
      }
      return value;
    };
    const get = <T>(route: string, params: Record<string, unknown> = {}): Promise<T> => {
      const [owner = "", name = ""] = this.#repo.split("/");
      // The client sends the last ETag back, so an unchanged answer is a 304 that costs no rate limit.
      return this.#github.request(route, { owner, repo: name, ...params }).then(response => {
        const asked = Number(response.headers["x-poll-interval"]) * 1000;
        if (asked > 0) { watch.asked = Math.max(watch.asked, asked); }
        return response.data as T;
      });
    };
    const streamed = (pullRequest: number) => this.#streams?.flowing(pullRequest) ?? false;
    const catchUp = via === "poll" && watch.catchUp === true && watch.since !== null;
    return { github: this.#github, repo: this.#repo, since: watch.since, get, settle, listens: own => this.#heard(own), streamed, catchUp };
  }

  // The interval after a success; after failures, the interval doubled per failure up to `maxBackoff`; after a rate
  // limit, until its reset.
  #wait(watch: Watch, error?: unknown) {
    if (isRateLimit(error)) { return Math.max(watch.interval, error.reset.getTime() - Date.now()); }
    return Math.max(watch.asked, Math.min(watch.interval * 2 ** watch.failures, Math.max(watch.interval, this.#maxBackoff)));
  }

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
            await outsideEvent(() => handler(event));
          } catch (error) {
            this.#onError(error, event);
          }
        }
      });
    }
  }

  // An async `changes` is not awaited, so the delivery is acknowledged before its fetches finish; `idle` waits for them.
  #feed(watch: Watch, delivery: EmitterWebhookEvent) {
    const { webhook } = watch.watcher;
    if (!webhook || this.#stopped || !this.#listened(watch)) { return; }
    const result = asEvent(() => webhook.changes(delivery, this.#context(watch, "webhook")));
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
  }

  #hook(watch: Watch) {
    const { webhook } = watch.watcher;
    if (!(this.#webhooks && webhook)) { return; }
    this.#webhooks.on(webhook.event, delivery => this.#feed(watch, delivery));
  }

  // A streamed event goes to each watcher whose webhook takes the delivery it stands for.
  #streamed({ name, payload }: Streamed) {
    const delivery = { id: `stream-${name}-${payload.action}`, name, payload };
    for (const watch of this.#watches) {
      const events: string[] = [watch.watcher.webhook?.event ?? []].flat();
      if (events.some(event => event === name || event === `${name}.${payload.action}`)) {
        this.#feed(watch, delivery as unknown as EmitterWebhookEvent);
      }
    }
  }

  // Streams run while a pull request type that a stream can fire has a listener.
  #syncStreams() {
    const heard = ["pull_request.opened", "pull_request.closed", "pull_request.conflicted", "pull_request.reviewed", "pull_request.checked"].some(own => this.#heard(own));
    if (heard && !this.#stopped) {
      this.#streams?.start();
    } else {
      this.#streams?.stop();
    }
  }

  #schedule(watch: Watch, wait = watch.interval) {
    const { poll } = watch.watcher;
    if (this.#stopped || !poll) { return; }
    if (!watch.catchUp) { watch.due = Date.now() + wait; }
    watch.timer = setTimeout(() => {
      watch.timer = undefined;
      let failed: unknown;
      watch.asked = 0;
      const context = this.#context(watch, "poll");
      watch.catchUp = false;
      watch.polling = (async () => {
        const started = new Date();
        try {
          this.#enqueue("poll", await asEvent(() => poll(context)));
          watch.since = started;
          watch.failures = 0;
        } catch (error) {
          failed = error;
          watch.failures += 1;
          this.#onError(error);
        }
      })().finally(() => {
        watch.polling = undefined;
        if (!context.catchUp || failed !== undefined) { watch.due = Date.now() + this.#wait(watch, failed); }
        const next = watch.again ? 0 : Math.max(0, (watch.due ?? 0) - Date.now());
        watch.again = false;
        if (this.#listened(watch)) { this.#schedule(watch, next); }
      });
    }, wait);
  }
}
