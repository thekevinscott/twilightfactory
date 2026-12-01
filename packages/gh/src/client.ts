import { createHash } from "node:crypto";
import { throttling } from "@octokit/plugin-throttling";
import { Octokit } from "@octokit/rest";

type Options = ConstructorParameters<typeof Octokit>[0];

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

const limitReset = (error: unknown): number | undefined => {
  const headers = (error as { response?: { headers?: Record<string, string | number | undefined> } }).response?.headers;
  if (String(headers?.["x-ratelimit-remaining"]) !== "0" || headers?.["x-ratelimit-reset"] === undefined) { return; }
  return Number(headers["x-ratelimit-reset"]) * 1000;
};

// The throttling plugin spaces writes and retries secondary limits, but on a primary limit it only retries the call
// that hit it; new calls would still go out. So the pool refuses them itself until the reset.
export const pooled = (pool: string, options: Options = {}): Octokit => {
  const octokit = new Throttled({
    log: silent,
    ...options,
    throttle: {
      id: pool,
      onRateLimit: () => false,
      onSecondaryRateLimit: (_retryAfter, _options, _octokit, retryCount) => retryCount === 0,
    },
  });
  octokit.hook.wrap("request", async (request, requestOptions) => {
    checkPaused(pool);
    try {
      return await request(requestOptions);
    } catch (error) {
      const reset = limitReset(error);
      if (reset === undefined) { throw error; }
      pausedUntil.set(pool, reset);
      throw new RateLimitError(new Date(reset), { cause: error });
    }
  });
  return octokit;
};

const tokenPool = (token: string) => `token:${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;

export const client = (token: string, options: Options = {}): Octokit => pooled(tokenPool(token), { auth: token, ...options });
