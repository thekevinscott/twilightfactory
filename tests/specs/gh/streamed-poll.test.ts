import * as gh from 'twilight-gh';
import { expect, test, vi } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const api = `https://api.github.com/repos/${repo}`;
const eventsUrl = 'https://api.github.com/event-subscriptions/sub_7/events';

const pullRequest = (number: number) => ({
  number,
  node_id: `PR_node${number}`,
  title: `Pull ${number}`,
  body: null,
  html_url: `https://github.com/${repo}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref: `branch-${number}`, sha: `sha${number}` },
  base: { ref: 'main' },
  state: 'open',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  merged: false,
  mergeable_state: 'clean',
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Pull requests 7 and 8 are open. GitHub streams 7's events and refuses a subscription to 8 alone.
const setup = () => {
  const requests: string[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    requests.push(url);
    const { pathname } = new URL(url);
    if (method === 'POST' && pathname === '/event-subscriptions') {
      const { resource_url } = JSON.parse(String(init.body)) as { resource_url: string };
      if (resource_url.endsWith('/pull/7')) { return json({ id: 'sub_7', events_url: eventsUrl, resource_url }, 201); }
      return json({ message: 'Unprocessable' }, 422);
    }
    if (url === eventsUrl) {
      return new Response(new ReadableStream<Uint8Array>(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    const detail = pathname.match(/\/pulls\/(?<number>\d+)$/)?.groups?.number;
    if (detail) { return json(pullRequest(Number(detail))); }
    if (pathname === `/repos/${repo}/pulls`) { return json([pullRequest(7), pullRequest(8)]); }
    return json({ message: 'Not Found' }, 404);
  };
  const hub = new gh.GH({ github: gh.client('gho_streamed_poll', { request: { fetch } }), repo, interval: 50, streams: true, onError: () => undefined });
  hub.on('pull_request.conflicted', () => undefined);
  const reads = (number: number) => requests.filter(url => url === `${api}/pulls/${number}`).length;
  return { hub, requests, reads };
};

test('It stops polling a pull request whose events stream in, and keeps polling one without a stream', async () => {
  const { hub, requests, reads } = setup();
  await vi.waitFor(() => expect(requests).toContain(eventsUrl));
  const settled = reads(8) + 1;
  await vi.waitFor(() => expect(reads(8)).toBeGreaterThanOrEqual(settled));
  const before = { 7: reads(7), 8: reads(8) };
  await vi.waitFor(() => expect(reads(8)).toBeGreaterThanOrEqual(before[8] + 3));
  await hub.stop();
  expect(before[7]).toBeGreaterThanOrEqual(1);
  expect(reads(7)).toBe(before[7]);
});
