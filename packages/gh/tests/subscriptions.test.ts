/**
 * gh's shared subscriptions: every machine watching one endpoint shares a single poll with ETags, to save the rate limit all of tf and its agents share (#448).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as gh from '../src/index.js';
import { expect, test, vi } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const ISSUES = 'api.github.com/repos/thekevinscott/twilightfactory/issues';

// One open issue, with an ETag so the proxy answers an unchanged read with 304, as GitHub does.
const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-subscriptions-'));
  mkdirSync(path.join(dir, path.dirname(ISSUES)), { recursive: true });
  const write = (numbers: number[]) => {
    writeFileSync(path.join(dir, `${ISSUES}.json`), JSON.stringify(numbers.map(number => ({ number, title: `Issue ${number}` }))));
    writeFileSync(path.join(dir, `${ISSUES}.headers.json`), JSON.stringify({ etag: `"issues-${numbers.join('-')}"` }));
  };
  write([1]);
  const session = globalThis.proxySession(dir);
  const reads = () => session.requests.filter(({ url }) => url.includes('/issues?')).length;
  return { session, reads, change: () => write([2, 1]) };
};

const hub = (session: ReturnType<typeof globalThis.proxySession>, token: string) =>
  gh.subscriptions({ github: async () => gh.client(token, { request: { fetch: session.fetch } }), repo });

/** Two subscribers to one endpoint cost one poll, and an unchanged 304 calls no one. */
test.skip('Machines watching the same endpoint share one poll, and each hears every change', async () => {
  const { session, reads, change } = fixture();
  const watched = hub(session, 'gho_subscriptions_shared');
  const pane = vi.fn();
  const epics = vi.fn();
  watched.subscribe(gh.openIssuesEndpoint, 100, pane);
  watched.subscribe(gh.openIssuesEndpoint, 100, epics);
  await vi.waitFor(() => expect(pane).toHaveBeenCalledTimes(1));
  await sleep(1000);
  // One poll every 100ms makes about ten reads a second; two polls would make twenty.
  expect(reads()).toBeLessThanOrEqual(14);
  expect(pane).toHaveBeenCalledTimes(1);
  change();
  await vi.waitFor(() => expect(pane).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(epics).toHaveBeenCalledTimes(2));
  watched.stop();
});

/** The poll runs at the shortest interval asked for, and goes back to the slower one when that subscriber leaves. */
test.skip('The endpoint polls as often as its most eager subscriber asks, and slows when that one leaves', async () => {
  const { session, reads } = fixture();
  const watched = hub(session, 'gho_subscriptions_eager');
  watched.subscribe(gh.openIssuesEndpoint, 60_000, () => undefined);
  const eager = watched.subscribe(gh.openIssuesEndpoint, 100, () => undefined);
  await sleep(1000);
  expect(reads()).toBeGreaterThanOrEqual(5);
  eager();
  await sleep(300);
  const after = reads();
  await sleep(700);
  expect(reads()).toBe(after);
  watched.stop();
});

/** A webhook only says something changed; the ping reads the endpoint now so tf acts at once. */
test.skip('A webhook ping reads the endpoint at once instead of waiting for its poll', async () => {
  const { session, reads, change } = fixture();
  const watched = hub(session, 'gho_subscriptions_ping');
  const listener = vi.fn();
  watched.subscribe(gh.openIssuesEndpoint, 60_000, listener);
  watched.ping(gh.openIssuesEndpoint.route);
  await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
  change();
  watched.ping(gh.openIssuesEndpoint.route);
  await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2));
  expect(reads()).toBe(2);
  watched.stop();
});

/** Two reads in flight for the same endpoint and token become one request. */
test.skip('Concurrent reads of the same endpoint through one token share a single request', async () => {
  const { session, reads } = fixture();
  const read = () =>
    gh
      .client('gho_subscriptions_coalesce', { request: { fetch: session.fetch } })
      .request(`GET ${gh.openIssuesEndpoint.route}`, { owner: 'thekevinscott', repo: 'twilightfactory', ...gh.openIssuesEndpoint.params });
  const [first, second] = await Promise.all([read(), read()]);
  expect(first.data).toEqual(second.data);
  expect(reads()).toBe(1);
});
