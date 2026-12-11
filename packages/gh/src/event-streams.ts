import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { Octokit } from '@octokit/rest';
import { asEvent } from './request-path.js';
import type { Detail } from './pull-request-watchers.js';
import { PER_PAGE } from './pull-request-watchers.js';

// GitHub Event Streams (preview), through the gh CLI's `event` commands: one subscription per pull request, no
// repository-wide stream. See `gh help event listen`.
const STATE = 'com.github.pull_request.state.changed.v1';
const HEAD = 'com.github.pull_request.head.changed.v1';
const CONFLICT = 'com.github.pull_request.merge_conflict.v1';
const CHECK_SUITE = 'com.github.pull_request.check_suite.status.changed.v1';
const REVIEW = 'com.github.pull_request.review.submitted.v1';
const TYPES = [STATE, HEAD, CONFLICT, CHECK_SUITE, REVIEW].join(',');

// Subscriptions expire after 24 hours; a new one is made this long before.
const RENEW = 60 * 60_000;
// setTimeout fires at once past this, which would renew a far-off subscription in a loop.
const MAX_TIMEOUT = 2 ** 31 - 1;
// A pull request gh could not subscribe (the account is not in the preview, or is at its cap) waits this long to try
// again, so a refusal costs one call per pull request now and then, not one per refresh.
const RETRY = 15 * 60_000;
// Each start spawns gh, and spawning blocks the event loop a few ms; thousands at once held the loop for seconds.
const STARTS = 4;

export interface StreamedPullRequest extends Detail {
  state: string;
  merged: boolean;
}

// A streamed event as the webhook delivery it stands for.
export interface Streamed {
  name: string;
  payload: { action: string } & Record<string, unknown>;
}

interface Subscription {
  id: string;
  expiresAt: string;
}

interface Listening {
  subscription?: Subscription;
  child?: ChildProcess;
  timer?: NodeJS.Timeout;
  ended: boolean;
}

export interface EventStreamsOptions {
  // Asked on each read, so a token that changes (a new sign-in) is picked up.
  github: Octokit | (() => Promise<Octokit>);
  repo: string | (() => Promise<string>);
  // The gh CLI.
  gh: string;
  // Ms between reads of the open pull requests, for ones opened since and listeners that ended.
  interval: number;
  deliver: (streamed: Streamed) => void;
}

// A `gh event listen --follow` per open pull request, kept by `refresh`. Nothing is stored: `subscription create`
// returns the active subscription when there is one, so a restart picks up the same subscriptions. Listeners are best
// effort: the polls catch whatever they miss, so their failures are dropped.
export const eventStreams = ({ github, repo, gh, interval, deliver }: EventStreamsOptions) => {
  const client = typeof github === 'function' ? github : async () => github;
  const repoName = typeof repo === 'string' ? async () => repo : repo;
  const where = async () => {
    const full = await repoName();
    const [owner = '', name = ''] = full.split('/');
    return { full, owner, repo: name };
  };
  const run = async (args: string[]) => (await promisify(execFile)(gh, args)).stdout;
  const open = new Map<number, Listening>();
  const refused = new Map<number, number>();
  let timer: NodeJS.Timeout | undefined;
  const waiting = new Set<number>();
  let starting = 0;

  const end = (number: number, entry: Listening) => {
    entry.ended = true;
    clearTimeout(entry.timer);
    entry.child?.kill();
    if (open.get(number) === entry) {
      open.delete(number);
    }
  };

  // A closed pull request's subscription is deleted, which frees its place under the account's cap.
  const close = (number: number) => {
    const entry = open.get(number);
    if (!entry) {
      return;
    }
    end(number, entry);
    if (entry.subscription) {
      void run(['event', 'subscription', 'delete', entry.subscription.id]).catch(() => undefined);
    }
  };

  const pullRequest = async (number: number) => {
    const { owner, repo: name } = await where();
    const octokit = await client();
    return (await asEvent(() => octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', { owner, repo: name, pull_number: number }), 'stream'))
      .data as StreamedPullRequest;
  };

  const read = async (url: string) => {
    const octokit = await client();
    return (await asEvent(() => octokit.request({ method: 'GET', url }), 'stream')).data as Record<string, unknown>;
  };

  // A state change says only that something changed: closed, or else reopened (which also covers ready for review and
  // back to draft).
  const actionOf = (type: string, pull: StreamedPullRequest) => {
    if (type !== STATE) {
      return 'synchronize';
    }
    return pull.state === 'closed' ? 'closed' : 'reopened';
  };

  const handle = async (number: number, line: string) => {
    const { type, data } = JSON.parse(line) as { type: string; data: { api_url: string } };
    if (type === REVIEW) {
      const [review, pull] = await Promise.all([read(data.api_url), pullRequest(number)]);
      deliver({ name: 'pull_request_review', payload: { action: 'submitted', review, pull_request: pull } });
      return;
    }
    if (type === CHECK_SUITE) {
      const suite = await read(data.api_url);
      deliver({ name: 'check_suite', payload: { action: 'completed', check_suite: { ...suite, pull_requests: [{ number }] } } });
      return;
    }
    const pull = await pullRequest(number);
    deliver({ name: 'pull_request', payload: { action: actionOf(type, pull), number, pull_request: pull } });
    if (pull.state === 'closed') {
      close(number);
    }
  };

  const listen = (number: number, entry: Listening, subscription: Subscription) => {
    entry.subscription = subscription;
    const child = spawn(gh, ['event', 'listen', '--subscription', subscription.id, '--follow'], { stdio: ['ignore', 'pipe', 'ignore'] });
    entry.child = child;
    child.on('error', () => undefined);
    createInterface({ input: child.stdout }).on('line', line => void handle(number, line).catch(() => undefined));
    // A listener that exits on its own is started again by the next refresh.
    child.on('exit', () => {
      if (!entry.ended) {
        end(number, entry);
      }
    });
    const wait = Math.min(MAX_TIMEOUT, Math.max(0, Date.parse(subscription.expiresAt) - RENEW - Date.now()));
    entry.timer = setTimeout(() => void renew(number, entry), wait);
  };

  const subscribe = async (number: number) =>
    JSON.parse(
      await run([
        'event',
        'subscription',
        'create',
        '--resource',
        `https://github.com/${(await where()).full}/pull/${number}`,
        '--event',
        TYPES,
        '--json',
        'id,expiresAt',
      ]),
    ) as Subscription;

  const start = async (number: number) => {
    const entry: Listening = { ended: false };
    open.set(number, entry);
    try {
      const subscription = await subscribe(number);
      if (!entry.ended) {
        listen(number, entry, subscription);
      }
    } catch {
      refused.set(number, Date.now() + RETRY);
      end(number, entry);
    }
  };

  // `subscription create` hands back the active subscription until it expires, so the old one is deleted first.
  const renew = async (number: number, entry: Listening) => {
    end(number, entry);
    if (entry.subscription) {
      await run(['event', 'subscription', 'delete', entry.subscription.id]).catch(() => undefined);
    }
    if (timer !== undefined && !open.has(number)) {
      await start(number);
    }
  };

  const next = () => {
    for (const number of waiting) {
      if (starting >= STARTS) {
        return;
      }
      waiting.delete(number);
      if (timer === undefined || open.has(number)) {
        continue;
      }
      starting += 1;
      void start(number).finally(started);
    }
  };

  const started = () => {
    starting -= 1;
    next();
  };

  const stopAll = () => {
    clearTimeout(timer);
    timer = undefined;
    waiting.clear();
    for (const [number, entry] of open) {
      end(number, entry);
    }
  };

  // Lines up each open pull request not listened to yet, and drops any that closed while waiting.
  const queue = (numbers: Set<number>) => {
    for (const number of waiting) {
      if (!numbers.has(number)) {
        waiting.delete(number);
      }
    }
    for (const number of numbers) {
      if (open.has(number) || (refused.get(number) ?? 0) > Date.now()) {
        continue;
      }
      waiting.add(number);
    }
    next();
  };

  // Listens to each open pull request not listened to yet and closes the listeners of closed ones.
  const refresh = async () => {
    const { owner, repo: name } = await where();
    const octokit = await client();
    const { data } = await asEvent(
      () => octokit.request('GET /repos/{owner}/{repo}/pulls', { owner, repo: name, state: 'open', per_page: PER_PAGE }),
      'stream',
    );
    const numbers = new Set(data.map(pull => pull.number));
    for (const number of open.keys()) {
      if (!numbers.has(number)) {
        close(number);
      }
    }
    queue(numbers);
  };

  const schedule = (wait: number) => {
    timer = setTimeout(() => {
      void refresh()
        .catch(() => undefined)
        .finally(() => {
          if (timer !== undefined) {
            schedule(interval);
          }
        });
    }, wait);
  };

  return {
    // Refreshes at once, then every interval, until `stop`. Does nothing while already started.
    start: () => {
      if (timer === undefined) {
        schedule(0);
      }
    },
    // Stops listening and keeps the subscriptions, so the next start reuses them.
    stop: stopAll,
    // A pull request whose listener is running, so its events arrive without a poll.
    flowing: (number: number) => open.get(number)?.child !== undefined,
  };
};
