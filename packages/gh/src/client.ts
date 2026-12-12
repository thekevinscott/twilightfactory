import { createHash } from 'node:crypto';
import { throttling } from '@octokit/plugin-throttling';
import Bottleneck from 'bottleneck';
import { LRUCache } from 'lru-cache';
import { Octokit } from '@octokit/rest';
import { type Calls, counted, routeOf, takePoolCallers, takePoolCalls } from './calls.js';
import { forgetHeld, holder } from './held.js';
import { sending } from './quiet.js';
import { inLine, lineOf, stallMs } from './lines.js';
import { callerOf, PATH_HEADER, pathOf } from './request-path.js';
import { type Fetch, timed } from './timed-fetch.js';

export { type Calls, takePoolCallers, takePoolCalls } from './calls.js';

type Options = ConstructorParameters<typeof Octokit>[0];

// Unversioned requests get 2022-11-28, which GitHub answers with `Deprecation: Tue, 10 Mar 2026 00:00:00 GMT` and
// `Sunset: Fri, 10 Mar 2028 00:00:00 GMT` (#468). None of 2026-03-10's breaking changes touch what tf reads.
export const API_VERSION = '2026-03-10';

const noop = () => undefined;

// Octokit's request log goes to console.error (every 304 counts as an error), which prints over Pi's UI.
// Callers get the errors as rejections, so nothing is lost.
export const silent: NonNullable<NonNullable<Options>['log']> = { debug: noop, info: noop, warn: noop, error: noop };

export class RateLimitError extends Error {
  override name = 'RateLimitError';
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
  if (until !== undefined && until > Date.now()) {
    throw new RateLimitError(new Date(until));
  }
};

type Headers = Record<string, string | number | undefined> | undefined;

// The throttling plugin only reacts once the limit is hit. Below a fifth of the limit, each call waits its share of
// the time to the reset, so the calls left last until then.
const limiters = new Map<string, Bottleneck>();

const limiter = (pool: string) => {
  const existing = limiters.get(pool);
  if (existing) {
    return existing;
  }
  // With no maxConcurrent, Bottleneck hands every queued call its start time at once, so a priority never jumped the
  // queue (#1888). One at a time keeps the rest queued; each job holds only its turn, and the call goes out after it.
  const created = new Bottleneck({ maxConcurrent: 1 });
  limiters.set(pool, created);
  return created;
};

const pace = (pool: string, headers: Headers) => {
  const remaining = Number(headers?.['x-ratelimit-remaining']);
  const limit = Number(headers?.['x-ratelimit-limit']);
  const reset = Number(headers?.['x-ratelimit-reset']) * 1000;
  if (!(remaining > 0 && limit > 0 && reset > 0)) {
    return;
  }
  const minTime = remaining < limit / 5 ? Math.max(0, reset - Date.now()) / remaining : 0;
  limiter(pool).updateSettings({ minTime });
};

const limitReset = (error: unknown): number | undefined => {
  const headers = (error as { response?: { headers?: Record<string, string | number | undefined> } }).response?.headers;
  if (String(headers?.['x-ratelimit-remaining']) !== '0' || headers?.['x-ratelimit-reset'] === undefined) {
    return;
  }
  return Number(headers['x-ratelimit-reset']) * 1000;
};

type Response = Awaited<ReturnType<Octokit['request']>>;

// GitHub answers an unchanged GET with 304, which costs no rate limit, so each pool remembers the last answer per URL.
const answers = new Map<string, LRUCache<string, Response>>();

const answersOf = (pool: string) => {
  const existing = answers.get(pool);
  if (existing) {
    return existing;
  }
  const created = new LRUCache<string, Response>({ max: 500 });
  answers.set(pool, created);
  return created;
};

const notModified = (error: unknown, cached: Response | undefined): Response | undefined => {
  const { status, response } = error as { status?: number; response?: { headers?: Response['headers'] } };
  if (!cached || status !== 304) {
    return;
  }
  return { ...cached, headers: { ...cached.headers, ...response?.headers } };
};

interface Endpoint {
  method: string;
  url: string;
  headers: Record<string, unknown>;
}

const conditional = async (pool: string, { method, url, headers }: Endpoint, send: (etag?: string) => Response | Promise<Response>) => {
  if (method !== 'GET' || headers['if-none-match'] !== undefined) {
    return send();
  }
  const key = `${url} ${String(headers.accept)}`;
  const cached = answersOf(pool).get(key);
  try {
    const response = await send(cached?.headers.etag);
    if (response.headers.etag) {
      answersOf(pool).set(key, response);
    }
    return response;
  } catch (error) {
    const replayed = notModified(error, cached);
    if (!replayed) {
      throw error;
    }
    return replayed;
  }
};

// Identical GETs in flight on one pool share one request: several machines often read the same input at once (#448).
// Only while it is younger than a stall: one GitHub never answered held every later identical read, so a bounded
// train tick ran again into the same hang (#2383).
const inFlight = new Map<string, { since: number; response: Promise<Response> }>();

const coalesced = (pool: string, { method, url, headers }: Endpoint, send: () => Promise<Response>) => {
  if (method !== 'GET' || headers['if-none-match'] !== undefined) {
    return send();
  }
  const key = `${pool} ${url} ${String(headers.accept)}`;
  const existing = inFlight.get(key);
  if (existing && Date.now() - existing.since < stallMs()) {
    return existing.response;
  }
  const started = send().finally(() => {
    if (inFlight.get(key)?.response === started) {
      inFlight.delete(key);
    }
  });
  inFlight.set(key, { since: Date.now(), response: started });
  return started;
};

// Drops every answer the process remembers, so a paused loop resumes on what GitHub says now (#3669).
export const forgetAnswers = () => {
  answers.clear();
  inFlight.clear();
  pausedUntil.clear();
  forgetHeld();
};

// The throttling plugin spaces GraphQL queries a second apart in its writes' line, so every write and every read
// waited behind all the queries the loop had queued: minutes, at the loop's volume (#1378). tf keeps its own lines.
// Writes, mutations included, still go one at a time a second apart, as GitHub asks.
const unlimited = new Bottleneck.Group();
interface Pacing {
  paced?: boolean;
  timeout?: number;
  budget?: number;
  background?: boolean;
  held?: boolean | 'first';
  urgent?: boolean;
}

const made = new WeakMap<Octokit, { pool: string; options: Options; pacing: Pacing }>();

// Bottleneck runs a lower priority first; 5 is its default.
const queued = (pool: string, { paced, urgent }: { paced: boolean; urgent: boolean }, endpoint: Endpoint, send: (priority: number) => Promise<Response>) => {
  const priority = urgent ? 0 : 5;
  const together = `${pool}${paced ? '' : ' unpaced'}${urgent ? ' urgent' : ''}`;
  return coalesced(together, endpoint, async () => {
    if (paced) {
      await limiter(pool).schedule({ priority }, async () => undefined);
    }
    return send(priority);
  });
};

// The throttling plugin spaces writes and retries secondary limits, but on a primary limit it only retries the call
// that hit it; new calls would still go out. So the pool refuses them itself until the reset.
// A one-shot read (`tf state`) isn't paced: its caller waits on it, and a paced read outlasts the wait (#724). It
// neither waits behind the pool's paced calls nor joins one in flight, as the loop answers `tf state` too (#1159).
// `timeout` bounds each try of a request, for a read whose caller gives up after a while (#836), and `budget` all the
// client's requests together, counted from its creation. Such a client fails a secondary limit rather than wait to retry (#838).
// A `held` client sends nothing: it answers a read with the pool's last answer to it, and rejects the rest. With
// `held: "first"` it sends only what the pool doesn't hold yet (#1403).
// An `urgent` client's calls go ahead of the rest in the pool's queues and lines: main's state reads and the red issue they
// file waited out a queue of agents' reads past the tick (#1848). It joins no call in flight, which may still be queued.
export const pooled = (
  pool: string,
  options: Options = {},
  { paced = true, timeout, budget, background = false, held = false, urgent = false }: Pacing = {},
): Octokit => {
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
  octokit.hook.wrap('request', async (request, requestOptions) => {
    requestOptions.headers = { 'x-github-api-version': API_VERSION, [PATH_HEADER]: pathOf(requestOptions), ...requestOptions.headers };
    const caller = `${callerOf()} ${routeOf(requestOptions.method, requestOptions.url)}`;
    checkPaused(pool);
    const hold = holder(pool, requestOptions, octokit.request.endpoint(requestOptions));
    const kept = hold.held(held);
    if (kept) {
      return kept;
    }
    try {
      const spaced = lineOf(pool, paced, background, requestOptions);
      const sendNow = async () => {
        checkPaused(pool);
        const endpoint = octokit.request.endpoint(requestOptions);
        // The hooks inside this one (throttling, auth) are bound to this same options object and ignore what is passed
        // to `request`, so the ETag goes on the object itself.
        return conditional(pool, endpoint, etag => {
          if (etag) {
            requestOptions.headers = { ...requestOptions.headers, 'if-none-match': etag };
          }
          return counted(pool, endpoint.url, caller, request(requestOptions));
        });
      };
      const response = await queued(pool, { paced, urgent }, octokit.request.endpoint(requestOptions), priority => inLine(spaced, sendNow, priority));
      if (paced) {
        pace(pool, response.headers);
      }
      hold.keep(response);
      return response;
    } catch (error) {
      if (paced) {
        pace(pool, (error as { response?: { headers?: Headers } }).response?.headers);
      }
      const reset = limitReset(error);
      if (reset === undefined) {
        throw error;
      }
      pausedUntil.set(pool, reset);
      throw new RateLimitError(new Date(reset), { cause: error });
    }
  });
  // Outside the hook above, so a request waiting for its turn in the pool counts as in flight (#3681).
  octokit.hook.wrap('request', (request, requestOptions) => sending(() => request(requestOptions)));
  made.set(octokit, { pool, options, pacing: { paced, timeout, budget, background, held } });
  return octokit;
};

// The same client, its calls put first.
export const urgentClient = (github: Octokit): Octokit => {
  const from = made.get(github);
  return from ? pooled(from.pool, from.options, { ...from.pacing, urgent: true }) : github;
};

const tokenPool = (token: string) => `token:${createHash('sha256').update(token).digest('hex').slice(0, 16)}`;

export const takeCalls = (token: string): Calls => takePoolCalls(tokenPool(token));

export const takeCallers = (token: string): [string, number][] => takePoolCallers(tokenPool(token));

export const client = (token: string, options: Options = {}, pacing: Pacing = {}): Octokit => pooled(tokenPool(token), { auth: token, ...options }, pacing);
