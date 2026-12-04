import * as gh from 'twilight-gh';
import { expect, test, vi } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const api = `https://api.github.com/repos/${repo}`;
const eventsUrl = 'https://api.github.com/event-subscriptions/sub_1/events';
const listUrl = `${api}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1`;
const closedAt = '2026-12-04T12:00:00Z';

const pullRequest = {
  number: 7,
  node_id: 'PR_node7',
  title: 'Streamed',
  body: null,
  html_url: `https://github.com/${repo}/pull/7`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref: 'branch-7', sha: 'sha7' },
  base: { ref: 'main' },
  state: 'open',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null as string | null,
  merged_at: null as string | null,
  merged: false,
  mergeable_state: 'clean',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Pull request 7 is open; its event stream sends what `send` is given. `subscribe` answers the subscription request.
const setup = ({ subscribe = 201 } = {}) => {
  const requests: { method: string; url: string }[] = [];
  const encoder = new TextEncoder();
  let push: (text: string) => void = () => undefined;
  const stream = () => {
    const body = new ReadableStream<Uint8Array>({
      start: controller => {
        push = text => controller.enqueue(encoder.encode(text));
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const subscription = () =>
    subscribe === 201
      ? json({ id: 'sub_1', events_url: eventsUrl, resource_url: pullRequest.html_url }, 201)
      : json({ message: 'Event subscriptions are not enabled for this account' }, subscribe);
  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    requests.push({ method, url });
    const { pathname, searchParams } = new URL(url);
    if (method === 'POST' && pathname === '/event-subscriptions') { return subscription(); }
    if (url === eventsUrl) { return stream(); }
    if (pathname === `/repos/${repo}/pulls/7`) {
      return json({ ...pullRequest, state: 'closed', closed_at: closedAt, merged_at: closedAt, merged: true });
    }
    if (pathname === `/repos/${repo}/pulls`) { return json(searchParams.get('state') === 'open' ? [pullRequest] : []); }
    return json({ message: 'Not Found' }, 404);
  };
  const errors: unknown[] = [];
  const hub = new gh.GH({
    github: gh.client('gho_stream', { request: { fetch } }),
    repo,
    interval: 60_000,
    streams: true,
    onError: error => void errors.push(error),
  });
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request.closed', event => void seen.push(event));
  const send = (type: string) => {
    const event = { specversion: '1.0', id: 'evt_1', type, source: pullRequest.html_url, data: { api_url: `${api}/pulls/7` } };
    push(`id: evt_1\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  return { hub, seen, errors, requests, send };
};

test('It fires pull_request.closed from a streamed state change, with no poll in between', async () => {
  const { hub, seen, requests, send } = setup();
  // GH polls once at the start (#949), so only a poll after the stream connected would count.
  await vi.waitFor(() => expect(requests.map(({ url }) => url)).toEqual(expect.arrayContaining([eventsUrl, listUrl])));
  const connected = requests.length;
  send('com.github.pull_request.state.changed.v1');
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  await hub.stop();
  expect(seen).toEqual([
    {
      type: 'pull_request.closed',
      via: 'webhook',
      key: `7:${closedAt}`,
      data: {
        number: 7,
        nodeId: 'PR_node7',
        title: 'Streamed',
        url: pullRequest.html_url,
        draft: false,
        author: 'thekevinbot',
        head: 'branch-7',
        base: 'main',
        merged: true,
      },
    },
  ]);
  expect(requests.slice(connected).map(({ url }) => url)).not.toContain(listUrl);
});

test('It falls back to polling alone, with no error, when GitHub refuses the subscription', async () => {
  const { hub, errors, requests } = setup({ subscribe: 403 });
  await vi.waitFor(() => expect(requests.map(({ method, url }) => `${method} ${url}`)).toContain('POST https://api.github.com/event-subscriptions'));
  await hub.stop();
  expect(errors).toEqual([]);
  expect(requests.map(({ url }) => url)).not.toContain(eventsUrl);
});
