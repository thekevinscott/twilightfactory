/**
 * Specs for on(event) on the endpoint cache: an event reads its endpoint through the same cache that subscribe uses, fed by pull request event streams
 * (#1157).
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import * as gh from '../src/index.js';

const repo = 'owner/name';
const api = `https://api.github.com/repos/${repo}`;

const pull = (number: number, state = 'open') => ({ id: number * 10, number, state, title: `pull ${number}` });

// A client of a token of its own, so no other test shares its ETags or in-flight reads.
const fakeGitHub = (answer: (url: URL) => unknown) => {
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    return Response.json(answer(new URL(url)));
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

const cacheOf = (github: ReturnType<typeof fakeGitHub>['github'], options: Partial<gh.EndpointCacheOptions> = {}) => {
  const cache = gh.endpointCache({ github: async () => github, repo, ...options });
  started.push(cache);
  return cache;
};

/** One endpoint has one poll, however many listeners and subscribers it has, so tf doesn't pay twice for the same read. */
test.skip("on(event) reads the event's endpoint, and shares its poll with a subscribe to the same endpoint", async () => {
  const { github, requests } = fakeGitHub(({ pathname }) => {
    if (pathname.endsWith('/pulls')) {
      return [pull(1)];
    }
    if (pathname.endsWith('/issues')) {
      return [{ id: 5, number: 5 }];
    }
    return { workflow_runs: [{ id: 9 }] };
  });
  const cache = cacheOf(github);
  const pulls: gh.Normalized[] = [];
  const issues: gh.Normalized[] = [];
  const runs: gh.Normalized[] = [];
  cache.on('pull_request', state => {
    pulls.push(state);
  });
  cache.on('issues', state => {
    issues.push(state);
  });
  cache.on('workflow_run', state => {
    runs.push(state);
  });
  await vi.waitFor(() => expect([pulls, issues, runs].map(seen => seen.length)).toEqual([1, 1, 1]));
  expect(pulls[0]?.order).toEqual(['10']);
  expect(issues[0]?.order).toEqual(['5']);
  expect(runs[0]?.order).toEqual(['9']);
  const own: gh.Normalized[] = [];
  cache.subscribe(
    gh.presets.pull_request,
    state => {
      own.push(state);
    },
    { interval: 1000 },
  );
  await vi.waitFor(() => expect(own).toHaveLength(1));
  expect(requests.filter(url => new URL(url).pathname.endsWith('/pulls'))).toHaveLength(1);
});

/** A one-minute default keeps tf's polling within the shared rate limit. */
test.skip('on(event) polls every minute unless the caller asks for another interval', async () => {
  vi.useFakeTimers();
  const { github, requests } = fakeGitHub(() => [pull(1)]);
  const cache = cacheOf(github);
  cache.on('pull_request', () => undefined);
  await vi.advanceTimersByTimeAsync(59_000);
  expect(requests).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1100);
  expect(requests).toHaveLength(2);
  cache.on('issues', () => undefined, { interval: 1000 });
  await vi.advanceTimersByTimeAsync(2100);
  expect(requests.filter(url => new URL(url).pathname.endsWith('/issues')).length).toBeGreaterThanOrEqual(3);
});

// A stand-in for the gh CLI: `event subscription create` answers sub_1, and `event listen` prints each line written to
// events.
const fakeGh = `#!/usr/bin/env bash
dir=$(dirname "$0")
case "$1 $2 $3" in
  "event subscription create")
    echo "{\\"id\\":\\"sub_1\\",\\"expiresAt\\":\\"$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)\\"}" ;;
  "event subscription delete") ;;
  "event listen "*)
    echo listening >> "$dir/listening"
    exec tail -n +1 -s 0.05 -f "$dir/events" ;;
esac
`;

const streaming = () => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-gh-on-'));
  const bin = join(dir, 'gh');
  writeFileSync(bin, fakeGh);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, 'events'), '');
  const send = () => {
    const event = { type: 'com.github.pull_request.head.changed.v1', data: { api_url: `${api}/pulls/7` } };
    appendFileSync(join(dir, 'events'), `${JSON.stringify(event)}\n`);
  };
  return { bin, send, listening: () => existsSync(join(dir, 'listening')) };
};

const lists = (requests: string[]) => requests.filter(url => new URL(url).pathname === `/repos/${repo}/pulls`).length;

/** An event stream pushes changes into the cache, so tf learns of them without waiting for the next poll. */
test.skip("A pull request's event stream writes into the pull_request cache, so subscribers see the change with no poll", async () => {
  const { bin, send, listening } = streaming();
  let latest = pull(7);
  const { github, requests } = fakeGitHub(({ pathname }) => (pathname.endsWith('/pulls/7') ? latest : [pull(7)]));
  const seen: gh.Normalized[] = [];
  cacheOf(github, { streams: true, gh: bin }).on('pull_request', state => {
    seen.push(state);
  });
  await vi.waitFor(() => expect(listening()).toBe(true));
  const before = lists(requests);
  latest = { ...pull(7), title: 'renamed' };
  send();
  await vi.waitFor(() => expect(seen.at(-1)?.byId['70']).toEqual(latest));
  latest = pull(7, 'closed');
  send();
  await vi.waitFor(() => expect(seen.at(-1)).toEqual({ byId: {}, order: [] }));
  expect(lists(requests)).toBe(before);
});
