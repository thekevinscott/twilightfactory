import { createHash } from "node:crypto";
import { throttling } from "@octokit/plugin-throttling";
import Bottleneck from "bottleneck";
import { LRUCache } from "lru-cache";
import { Octokit } from "@octokit/rest";
import { holder } from "./held.js";
import { isWrite, PATH_HEADER, pathOf, type Sent } from "./request-path.js";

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

// Calls per kind since the last take, so tf can log what its share of the token's rate limit goes to (#1114).
export interface Calls { pr: number; issue: number; run: number; graphql: number; other: number }

const noCalls = (): Calls => ({ pr: 0, issue: 0, run: 0, graphql: 0, other: 0 });

const calls = new Map<string, Calls>();

const callKind = (url: string): keyof Calls => {
  const path = new URL(url, "https://api.github.com").pathname;
  if (path === "/graphql") { return "graphql"; }
  const [, , , , resource] = path.split("/");
  if (path.startsWith("/repos/") && resource === "pulls") { return "pr"; }
  if (path.startsWith("/repos/") && resource === "issues") { return "issue"; }
  if (path.startsWith("/repos/") && resource === "actions") { return "run"; }
  return "other";
};

const count = (pool: string, url: string) => {
  const counts = calls.get(pool) ?? noCalls();
  counts[callKind(url)] += 1;
  calls.set(pool, counts);
};

// A 304 and a call that never got an answer cost no rate limit.
const counted = async (pool: string, url: string, sent: Response | Promise<Response>) => {
  try {
    const answer = await sent;
    count(pool, url);
    return answer;
  } catch (error) {
    const { status } = error as { status?: number };
    if (status !== undefined && status !== 304) { count(pool, url); }
    throw error;
  }
};

export const takePoolCalls = (pool: string): Calls => {
  const counts = calls.get(pool) ?? noCalls();
  calls.delete(pool);
  return counts;
};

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

type Fetch = typeof globalThis.fetch;

const NO_BODY = new Set([101, 204, 205, 304]);

const timedOut = (signal: AbortSignal) => new Promise<never>((_, reject) => {
  if (signal.aborted) { reject(signal.reason); }
  signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});

// The whole answer, read before `signal` aborts.
const readWithin = async (fetch: Fetch, input: Parameters<Fetch>[0], init: RequestInit, signal: AbortSignal) => {
  const response = await Promise.race([fetch(input, { ...init, signal }), timedOut(signal)]);
  try {
    const body = NO_BODY.has(response.status) ? null : await Promise.race([response.arrayBuffer(), timedOut(signal)]);
    const answer = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    Object.defineProperty(answer, "url", { value: response.url });
    return answer;
  } catch (error) {
    response.body?.cancel().catch(() => undefined);
    throw error;
  }
};

// GitHub sometimes stalls an answer, before its headers or mid-body, and undici waits five minutes for each (#836). So
// each try gets `ms` for the whole answer, and a read that stalls is asked once more; a write is never sent twice.
// Every try also ends once `spent` aborts, so stalls in a row can't add up past the caller's wait (#838).
const timed = (fetch: Fetch, ms: number, spent?: AbortSignal): Fetch => async (input, init = {}) => {
  spent?.throwIfAborted();
  const tryOnce = (deadline: AbortSignal) =>
    readWithin(fetch, input, init, AbortSignal.any([deadline, ...(spent ? [spent] : []), ...(init.signal ? [init.signal] : [])]));
  const first = AbortSignal.timeout(ms);
  const retry = (init.method ?? "GET").toUpperCase() === "GET";
  return tryOnce(first).catch((error: unknown) => {
    if (!(retry && first.aborted) || init.signal?.aborted || spent?.aborted) { throw error; }
    return tryOnce(AbortSignal.timeout(ms));
  });
};

// The throttling plugin spaces GraphQL queries a second apart in its writes' line, so every write and every read
// waited behind all the queries the loop had queued: minutes, at the loop's volume (#1378). tf keeps its own lines.
// Writes, mutations included, still go one at a time a second apart, as GitHub asks.
const unlimited = new Bottleneck.Group();
const lines = new Map<string, Bottleneck>();

const line = (key: string) => {
  const existing = lines.get(key);
  if (existing) { return existing; }
  const created = new Bottleneck({ maxConcurrent: 1, minTime: 1000 });
  lines.set(key, created);
  return created;
};

// <FLAG:3> The loop's queries keep the one a second they had, which caps its GraphQL volume until #1377 cuts it.
// A read someone waits on (`paced: false`) skips that line. A background client's queries keep a line of their own,
// so the loop's sweep over every worktree doesn't hold up an agent's PR by half a minute (#1324).
const lineOf = (pool: string, paced: boolean, background: boolean, sent: Sent) => {
  if (isWrite(sent)) { return line(`${pool} writes`); }
  if (sent.url !== "/graphql" || !paced) { return; }
  return line(background ? `${pool} background queries` : `${pool} queries`);
};

interface Pacing { paced?: boolean; timeout?: number; budget?: number; background?: boolean; held?: boolean | "first" }

// The throttling plugin spaces writes and retries secondary limits, but on a primary limit it only retries the call
// that hit it; new calls would still go out. So the pool refuses them itself until the reset.
// A one-shot read (`tf state`) isn't paced: its caller waits on it, and a paced read outlasts the wait (#724). It
// neither waits behind the pool's paced calls nor joins one in flight, as the loop answers `tf state` too (#1159).
// `timeout` bounds each try of a request, for a read whose caller gives up after a while (#836), and `budget` all the
// client's requests together, counted from its creation. Such a client fails a secondary limit rather than wait to retry (#838).
// A `held` client sends nothing: it answers a read with the pool's last answer to it, and rejects the rest. With
// `held: "first"` it sends only what the pool doesn't hold yet (#1403).
export const pooled = (pool: string, options: Options = {}, { paced = true, timeout, budget, background = false, held = false }: Pacing = {}): Octokit => {
  const fetch = options.request?.fetch as Fetch | undefined;
  const spent = budget === undefined ? undefined : AbortSignal.timeout(budget);
  const octokit = new Throttled({
    log: silent,
    ...options,
    // @octokit/request logs through request.log, not the client's log, e.g. a deprecation header's warning (#462).
    request: { log: silent, ...options.request, ...(timeout === undefined ? {} : { fetch: timed(fetch ?? globalThis.fetch, timeout, spent) }) },
    throttle: {
      id: pool,
      write: unlimited,
      onRateLimit: () => false,
      onSecondaryRateLimit: (_retryAfter, _options, _octokit, retryCount) => timeout === undefined && retryCount === 0,
    },
  });
  octokit.hook.wrap("request", async (request, requestOptions) => {
    requestOptions.headers = { "x-github-api-version": API_VERSION, [PATH_HEADER]: pathOf(requestOptions), ...requestOptions.headers };
    checkPaused(pool);
    const hold = holder(pool, requestOptions, octokit.request.endpoint(requestOptions));
    const kept = hold.held(held);
    if (kept) { return kept; }
    try {
      const spaced = lineOf(pool, paced, background, requestOptions);
      const sendNow = async () => {
        checkPaused(pool);
        const endpoint = octokit.request.endpoint(requestOptions);
        // The hooks inside this one (throttling, auth) are bound to this same options object and ignore what is passed
        // to `request`, so the ETag goes on the object itself.
        return conditional(pool, endpoint, etag => {
          if (etag) { requestOptions.headers = { ...requestOptions.headers, "if-none-match": etag }; }
          return counted(pool, endpoint.url, request(requestOptions));
        });
      };
      const send = () => (spaced ? spaced.schedule(sendNow) : sendNow());
      const endpoint = octokit.request.endpoint(requestOptions);
      const response = paced ? await coalesced(pool, endpoint, () => limiter(pool).schedule(send)) : await coalesced(`${pool} unpaced`, endpoint, send);
      if (paced) { pace(pool, response.headers); }
      hold.keep(response);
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

export const takeCalls = (token: string): Calls => takePoolCalls(tokenPool(token));

export const client = (token: string, options: Options = {}, pacing: Pacing = {}): Octokit =>
  pooled(tokenPool(token), { auth: token, ...options }, pacing);
