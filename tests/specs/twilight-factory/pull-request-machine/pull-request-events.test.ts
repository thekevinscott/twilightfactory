import { afterEach, expect, test, vi } from 'vitest';
import type * as gh from 'twilight-gh';
import { pullRequestEvents } from '../../../../packages/twilight-factory/src/pull-request-events.ts';
import { checkout, git } from '../implementors/fakes.ts';

// #1112: an event for a pull request runs that pull request's machine at once, with no poll in between.

const repo = 'owner/name';
const api = `https://api.github.com/repos/${repo}`;
const eventsUrl = 'https://api.github.com/event-subscriptions/sub_1/events';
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

const noHub: gh.Subscriptions = { subscribe: () => () => undefined, stop: () => undefined } as unknown as gh.Subscriptions;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// Pull request 7 is open on a checkout of owner/name; its event stream sends what `send` is given.
const setup = () => {
  const { cwd } = checkout();
  git(cwd, 'remote', 'set-url', 'origin', `git@github.com:${repo}.git`);
  // The closed pass pulls main; it fails at once instead of reaching GitHub.
  vi.stubEnv('GIT_SSH_COMMAND', 'false');
  vi.stubEnv('GH_TOKEN', 'gho_stream');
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
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    requests.push({ method, url });
    const { pathname, searchParams } = new URL(url);
    if (method === 'POST' && pathname === '/event-subscriptions') {
      return json({ id: 'sub_1', events_url: eventsUrl, resource_url: pullRequest.html_url }, 201);
    }
    if (url === eventsUrl) { return stream(); }
    if (pathname === `/repos/${repo}/pulls/7`) {
      return json({ ...pullRequest, state: 'closed', closed_at: closedAt, merged_at: closedAt, merged: true });
    }
    if (pathname === `/repos/${repo}/pulls`) { return json(searchParams.get('state') === 'open' ? [pullRequest] : []); }
    if (pathname === `/repos/${repo}/issues`) { return json([]); }
    return json({ message: 'Not Found' }, 404);
  });
  const send = (type: string) => {
    const event = { specversion: '1.0', id: 'evt_1', type, source: pullRequest.html_url, data: { api_url: `${api}/pulls/7` } };
    push(`id: evt_1\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  return { cwd, requests, send };
};

test("A streamed close runs that pull request's machine, with no poll in between", async () => {
  const { cwd, requests, send } = setup();
  const ran: unknown[] = [];
  const closed = { onNotice: () => undefined, onBuilt: () => undefined };
  const events = await pullRequestEvents(cwd, () => undefined, () => undefined, undefined, closed, { hub: noHub, watch: 60_000, poll: 60_000 }, number => {
    ran.push(number);
  });
  events.start();
  const lists = () => requests.filter(({ url }) => new URL(url).pathname === `/repos/${repo}/pulls`).length;
  // The closed pass and GH's first poll each read the list once at the start.
  await vi.waitFor(() => {
    expect(requests.map(({ url }) => url)).toContain(eventsUrl);
    expect(lists()).toBeGreaterThanOrEqual(2);
  });
  const connected = lists();
  send('com.github.pull_request.state.changed.v1');
  await vi.waitFor(() => expect(ran.length).toBeGreaterThan(0));
  events.stop();
  expect(ran).toEqual([7]);
  expect(lists()).toBe(connected);
});
