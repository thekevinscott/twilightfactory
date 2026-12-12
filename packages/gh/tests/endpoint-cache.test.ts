/** Specs for subscribe(endpoint, callback, { interval }), which keeps one normalized cache per GitHub endpoint and polls it for every subscriber (#1156). */
import { randomUUID } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import * as gh from '../src/index.js';

const repo = 'owner/name';
const issuesUrl = `https://api.github.com/repos/${repo}/issues?state=open&per_page=100`;
const endpoint: gh.Endpoint = { route: '/repos/{owner}/{repo}/issues', params: { state: 'open', per_page: 100 } };

const item = (id: number, title = `title ${id}`) => ({ id, title });

// A client of a token of its own, so no other test shares its ETags or in-flight reads.
const fakeGitHub = (answer: () => unknown) => {
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    return Response.json(answer());
  };
  return { github: gh.client(randomUUID(), { request: { fetch } }), requests };
};

const started: gh.EndpointCache[] = [];
afterEach(() => {
  for (const cache of started.splice(0)) {
    cache.stop();
  }
  vi.useRealTimers();
});

const cacheOf = (github: ReturnType<typeof fakeGitHub>['github']) => {
  const cache = gh.endpointCache({ github: async () => github, repo });
  started.push(cache);
  return cache;
};

/** Entries are keyed by id, so subscribers can compare items across polls. */
test.skip('The first subscriber gets the endpoint once gh has fetched it, normalized by id', async () => {
  const { github } = fakeGitHub(() => [item(2), item(1)]);
  const seen: gh.Normalized[] = [];
  cacheOf(github).subscribe(
    endpoint,
    state => {
      seen.push(state);
    },
    { interval: 60_000 },
  );
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  expect(seen[0]).toEqual({ byId: { 2: item(2), 1: item(1) }, order: ['2', '1'] });
});

/** A late subscriber costs no request. */
test.skip('A later subscriber gets the cached copy at once, without a fetch', async () => {
  let items = [item(1)];
  const { github, requests } = fakeGitHub(() => items);
  const cache = cacheOf(github);
  const first: gh.Normalized[] = [];
  cache.subscribe(
    endpoint,
    state => {
      first.push(state);
    },
    { interval: 60_000 },
  );
  await vi.waitFor(() => expect(first).toHaveLength(1));
  items = [item(9)];
  const later: gh.Normalized[] = [];
  cache.subscribe(
    endpoint,
    state => {
      later.push(state);
    },
    { interval: 60_000 },
  );
  await vi.waitFor(() => expect(later).toHaveLength(1));
  expect(later[0]?.order).toEqual(['1']);
  expect(requests).toEqual([issuesUrl]);
});

/** Subscribers hear only real changes, not every poll. */
test.skip('gh polls the endpoint on the interval and calls back only on a change', async () => {
  vi.useFakeTimers();
  let items = [item(1)];
  const { github, requests } = fakeGitHub(() => items);
  const seen: gh.Normalized[] = [];
  cacheOf(github).subscribe(
    endpoint,
    state => {
      seen.push(state);
    },
    { interval: 1000 },
  );
  // The client's rate limiter runs on timers too, so a read takes some fake milliseconds.
  await vi.advanceTimersByTimeAsync(100);
  expect(seen).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(requests).toHaveLength(2);
  expect(seen).toHaveLength(1);
  items = [item(1), item(2)];
  await vi.advanceTimersByTimeAsync(1000);
  expect(requests).toHaveLength(3);
  expect(seen.map(state => state.order)).toEqual([['1'], ['1', '2']]);
});

/** A webhook or stream event updates the cache directly, so subscribers hear it before the next poll. */
test.skip("A pushed event writes into the endpoint's cache and reaches its subscribers", async () => {
  const { github } = fakeGitHub(() => [item(1)]);
  const cache = cacheOf(github);
  const seen: gh.Normalized[] = [];
  cache.subscribe(
    endpoint,
    state => {
      seen.push(state);
    },
    { interval: 60_000 },
  );
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  cache.write(endpoint, item(1, 'renamed'));
  cache.write(endpoint, item(3));
  cache.write(endpoint, item(3));
  cache.remove(endpoint, 1);
  expect(seen.map(state => state.byId)).toEqual([{ 1: item(1) }, { 1: item(1, 'renamed') }, { 1: item(1, 'renamed'), 3: item(3) }, { 3: item(3) }]);
  expect(cache.get(endpoint)).toEqual({ byId: { 3: item(3) }, order: ['3'] });
});

/** An endpoint nobody reads is not polled, so it costs no rate limit. */
test.skip('With its last subscriber gone, gh stops polling the endpoint', async () => {
  vi.useFakeTimers();
  const { github, requests } = fakeGitHub(() => [item(1)]);
  const unsubscribe = cacheOf(github).subscribe(endpoint, () => undefined, { interval: 1000 });
  await vi.advanceTimersByTimeAsync(0);
  unsubscribe();
  await vi.advanceTimersByTimeAsync(5000);
  expect(requests).toHaveLength(1);
});
