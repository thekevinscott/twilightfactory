import { createHash } from "node:crypto";
import { throttling } from "@octokit/plugin-throttling";
import Bottleneck from "bottleneck";
import { LRUCache } from "lru-cache";
import { Octokit } from "@octokit/rest";
import { RequestTimeoutError } from "./request-timeout.js";

type Options = ConstructorParameters<typeof Octokit>[0];

// Unversioned requests get 2022-11-28, which GitHub answers with `Deprecation: Tue, 10 Mar 2026 00:00:00 GMT` and
// `Sunset: Fri, 10 Mar 2028 00:00:00 GMT` (#468). None of 2026-03-10's breaking changes touch what tf reads.
export const API_VERSION = "2026-03-10";

const noop = () => undefined;

// Octokit's request log goes to console.error (every 304 counts as an error), which prints over Pi's UI.
// Callers get the errors as rejections, so nothing is lost.
export const silent: NonNullable<NonNullable<Options>["log"]> = { debug: noop, info: noop, warn: noop, error: noop };

export class RateLimitError extends Error {
  override name = "RateLimitError";
  readonly reset: Date;
  constructor(reset: Date, options?: ErrorOptions) {
    super(`GitHub rate limit until ${reset.toISOString()}`, options);
    this.reset = reset;
  }
}

export const isRateLimit = (error: unknown): error is RateLimitError => error instanceof RateLimitError;

// The deadline covers the throttle's queue and the body as well as the fetch; the abort frees the socket.
const deadline = <T>(ms: number | undefined, { method, url }: Endpoint, options: { request?: object }, send: () => Promise<T>) => {
  if (ms === undefined) { return send(); }
  const controller = new AbortController();
  options.request = { ...options.request, signal: controller.signal };
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new RequestTimeoutError(method, url, ms);
      controller.abort(error);
      reject(error);
    }, ms);
  });
  return Promise.race([send(), expired]).finally(() => clearTimeout(timer));
};

const Throttled = Octokit.plugin(throttling);

// Keyed like the throttle's pools, so every client of a token in the process waits out the same reset.
const pausedUntil = new Map<string, number>();

const checkPaused = (pool: string) => {
  const until = pausedUntil.get(pool);
  if (until !== undefined && until > Date.now()) { throw new RateLimitError(new Date(until)); }
};

type Headers = Record<string, string | number | undefined> | undefined;

// The throttling plugin only reacts once the limit is hit. Below a fifth of the limit, each call waits its share of
// the time to the reset, so the calls left last until then.
const limiters = new Map<string, Bottleneck>();

const limiter = (pool: string) => {
  const existing = limiters.get(pool);
  if (existing) { return existing; }
  const created = new Bottleneck();
  limiters.set(pool, created);
  return created;
};

const pace = (pool: string, headers: Headers) => {
  const remaining = Number(headers?.["x-ratelimit-remaining"]);
  const limit = Number(headers?.["x-ratelimit-limit"]);
  const reset = Number(headers?.["x-ratelimit-reset"]) * 1000;
  if (!(remaining > 0 && limit > 0 && reset > 0)) { return; }
  const minTime = remaining < limit / 5 ? Math.max(0, reset - Date.now()) / remaining : 0;
  limiter(pool).updateSettings({ minTime });
};

const limitReset = (error: unknown): number | undefined => {
  const headers = (error as { response?: { headers?: Record<string, string | number | undefined> } }).response?.headers;
  if (String(headers?.["x-ratelimit-remaining"]) !== "0" || headers?.["x-ratelimit-reset"] === undefined) { return; }
  return Number(headers["x-ratelimit-reset"]) * 1000;
};

type Response = Awaited<ReturnType<Octokit["request"]>>;

// GitHub answers an unchanged GET with 304, which costs no rate limit, so each pool remembers the last answer per URL.
const answers = new Map<string, LRUCache<string, Response>>();

const answersOf = (pool: string) => {
  const existing = answers.get(pool);
  if (existing) { return existing; }
  const created = new LRUCache<string, Response>({ max: 500 });
  answers.set(pool, created);
  return created;
};

const notModified = (error: unknown, cached: Response | undefined): Response | undefined => {
  const { status, response } = error as { status?: number; response?: { headers?: Response["headers"] } };
  if (!cached || status !== 304) { return; }
  return { ...cached, headers: { ...cached.headers, ...response?.headers } };
};

interface Endpoint {
  method: string;
  url: string;
  headers: Record<string, unknown>;
}

const conditional = async (pool: string, { method, url, headers }: Endpoint, send: (etag?: string) => Response | Promise<Response>) => {
  if (method !== "GET" || headers["if-none-match"] !== undefined) { return send(); }
  const key = `${url} ${String(headers.accept)}`;
  const cached = answersOf(pool).get(key);
  try {
    const response = await send(cached?.headers.etag);
    if (response.headers.etag) { answersOf(pool).set(key, response); }
    return response;
  } catch (error) {
    const replayed = notModified(error, cached);
    if (!replayed) { throw error; }
    return replayed;
  }
};

// Identical GETs in flight on one pool share one request: several machines often read the same input at once (#448).
const inFlight = new Map<string, Promise<Response>>();

const coalesced = (pool: string, { method, url, headers }: Endpoint, send: () => Promise<Response>) => {
  if (method !== "GET" || headers["if-none-match"] !== undefined) { return send(); }
  const key = `${pool} ${url} ${String(headers.accept)}`;
  const existing = inFlight.get(key);
  if (existing) { return existing; }
  const started = send().finally(() => inFlight.delete(key));
  inFlight.set(key, started);
  return started;
};

interface Pacing {
  paced?: boolean;
  timeout?: number;
}

// The throttling plugin spaces writes and retries secondary limits, but on a primary limit it only retries the call
// that hit it; new calls would still go out. So the pool refuses them itself until the reset.
// A one-shot read (`tf state`) isn't paced: its caller waits on it, and a paced read outlasts the wait (#724).
// For the same reason it gives each request a timeout, and fails a secondary limit rather than wait 60s to retry (#838).
export const pooled = (pool: string, options: Options = {}, { paced = true, timeout }: Pacing = {}): Octokit => {
  const octokit = new Throttled({
    log: silent,
    ...options,
    // @octokit/request logs through request.log, not the client's log, e.g. a deprecation header's warning (#462).
    request: { log: silent, ...options.request },
    throttle: {
      id: pool,
      onRateLimit: () => false,
      onSecondaryRateLimit: (_retryAfter, _options, _octokit, retryCount) => timeout === undefined && retryCount === 0,
    },
  });
  octokit.hook.wrap("request", async (request, requestOptions) => {
    requestOptions.headers = { "x-github-api-version": API_VERSION, ...requestOptions.headers };
    checkPaused(pool);
    try {
      const response = await coalesced(pool, octokit.request.endpoint(requestOptions), () => limiter(pool).schedule(async () => {
        checkPaused(pool);
        const endpoint = octokit.request.endpoint(requestOptions);
        // The hooks inside this one (throttling, auth) are bound to this same options object and ignore what is passed
        // to `request`, so the ETag and the abort signal go on the object itself.
        return deadline(timeout, endpoint, requestOptions, () => conditional(pool, endpoint, etag => {
          if (etag) { requestOptions.headers = { ...requestOptions.headers, "if-none-match": etag }; }
          return request(requestOptions);
        }));
      }));
      if (paced) { pace(pool, response.headers); }
      return response;
    } catch (error) {
      if (paced) { pace(pool, (error as { response?: { headers?: Headers } }).response?.headers); }
      const reset = limitReset(error);
      if (reset === undefined) { throw error; }
      pausedUntil.set(pool, reset);
      throw new RateLimitError(new Date(reset), { cause: error });
    }
  });
  return octokit;
};

const tokenPool = (token: string) => `token:${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;

export const client = (token: string, options: Options = {}, pacing: Pacing = {}): Octokit =>
  pooled(tokenPool(token), { auth: token, ...options }, pacing);
