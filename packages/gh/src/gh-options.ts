import type { Octokit } from '@octokit/rest';
import { isRateLimit } from './client.js';
import type { GitHubEvent, Watcher } from './events.js';
import type { GHEvents } from './gh-events.js';

export interface GHOptions {
  github: Octokit;
  repo: string;
  // Checks webhook signatures; without it `receive` rejects and events come from polls only.
  secret?: string;
  // Default ms between polls, for events with no interval of their own. The first poll runs at once.
  interval?: number;
  // Ms between polls per event type or family. Types that share a read poll at the shortest interval set for any.
  intervals?: { [K in keyof GHEvents]?: number };
  // Where a caller's copy of a type's changes left off, so the first poll reads only what changed after it.
  since?: { [K in keyof GHEvents]?: Date };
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

export interface Watch {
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
  // Polls ended, answered or failed, so a watch that has not answered its first poll counts as busy (#3681).
  polls: number;
}

// `pull_request.opened` is heard by `pull_request.opened` and `pull_request`.
export const listenersOf = (type: string) => type.split('.').map((_, index, parts) => parts.slice(0, index + 1).join('.'));

export const covers = (listened: string, type: string) => type === listened || type.startsWith(`${listened}.`);

// The wait after a poll: the interval after a success; after failures, the interval doubled per failure up to
// `maxBackoff`; after a rate limit, until its reset.
export const backoff = (watch: Watch, maxBackoff: number, error?: unknown) => {
  if (isRateLimit(error)) {
    return Math.max(watch.interval, error.reset.getTime() - Date.now());
  }
  return Math.max(watch.asked, Math.min(watch.interval * 2 ** watch.failures, Math.max(watch.interval, maxBackoff)));
};

// A listened watch yet to answer its first poll or with a poll under way, or events still being handled (#3681).
export const polling = (watches: Watch[], listened: (watch: Watch) => boolean, handling: number) =>
  handling > 0 || watches.some(watch => listened(watch) && watch.watcher.poll !== undefined && (watch.polls === 0 || watch.polling !== undefined));
