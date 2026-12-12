/**
 * gh follows open pull requests with `gh event listen` streams and fires their events without waiting for the next poll, falling back to the poll when it can't subscribe (#948).
 */
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as gh from '../src/index.js';
import { expect, test, vi } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const api = `https://api.github.com/repos/${repo}`;
const listUrl = `${api}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1`;
const resource = `https://github.com/${repo}/pull/7`;
const closedAt = '2026-12-04T12:00:00Z';
const types = [
  'com.github.pull_request.state.changed.v1',
  'com.github.pull_request.head.changed.v1',
  'com.github.pull_request.merge_conflict.v1',
  'com.github.pull_request.check_suite.status.changed.v1',
  'com.github.pull_request.review.submitted.v1',
].join(',');

const pullRequest = {
  number: 7,
  node_id: 'PR_node7',
  title: 'Streamed',
  body: null,
  html_url: resource,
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

// A stand-in for the gh CLI. `event subscription create` answers sub_<n> for its nth call, expiring at the time in
// expiry-<n> or a day out, and fails while `refuse` exists. `event listen` prints each line written to events. Where tail
// can't use inotify it polls once a second, as long as vi.waitFor waits, so it polls faster.
const fakeGh = `#!/usr/bin/env bash
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
case "$1 $2 $3" in
  "event subscription create")
    [ -e "$dir/refuse" ] && { echo "event subscriptions are not enabled for this account" >&2; exit 1; }
    n=$(( $(cat "$dir/created" 2>/dev/null || echo 0) + 1 ))
    echo "$n" > "$dir/created"
    expires=$(cat "$dir/expiry-$n" 2>/dev/null || date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)
    echo "{\\"id\\":\\"sub_$n\\",\\"expiresAt\\":\\"$expires\\"}" ;;
  "event subscription delete") ;;
  "event listen "*)
    echo "Listening" >&2
    exec tail -n +1 -s 0.05 -f "$dir/events" ;;
esac
`;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Pull request 7 is open, and reads closed once `closed` is set.
const setup = ({ refuse = false, expiry = [] as string[] } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-gh-events-'));
  const bin = join(dir, 'gh');
  writeFileSync(bin, fakeGh);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, 'events'), '');
  if (refuse) {
    writeFileSync(join(dir, 'refuse'), '');
  }
  for (const [index, time] of expiry.entries()) {
    writeFileSync(join(dir, `expiry-${index + 1}`), time);
  }
  const requests: { method: string; url: string }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    requests.push({ method, url });
    const { pathname, searchParams } = new URL(url);
    if (pathname === `/repos/${repo}/pulls/7`) {
      return json({ ...pullRequest, state: 'closed', closed_at: closedAt, merged_at: closedAt, merged: true });
    }
    if (pathname === `/repos/${repo}/pulls`) {
      return json(searchParams.get('state') === 'open' ? [pullRequest] : []);
    }
    return json({ message: 'Not Found' }, 404);
  };
  const errors: unknown[] = [];
  const hub = new gh.GH({
    github: gh.client('gho_stream', { request: { fetch } }),
    repo,
    interval: 60_000,
    streams: true,
    gh: bin,
    onError: error => void errors.push(error),
  });
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request.closed', event => void seen.push(event));
  const calls = () => {
    try {
      return readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  const send = (type: string) => {
    const event = { specversion: '1.0', id: 'evt_1', type, source: resource, data: { api_url: `${api}/pulls/7` } };
    appendFileSync(join(dir, 'events'), `${JSON.stringify(event)}\n`);
  };
  return { hub, seen, errors, requests, calls, send };
};

const create = `event subscription create --resource ${resource} --event ${types} --json id,expiresAt`;

/** A streamed state change fires pull_request.closed at once. gh polls once at the start (#949), so only a list poll after the stream started would count against it. */
test.skip('It follows a pull request with gh event listen and fires pull_request.closed from its state change, with no poll in between', async () => {
  const { hub, seen, requests, calls, send } = setup();
  // GH polls once at the start (#949), so only a poll after gh started listening would count.
  await vi.waitFor(() => expect(calls()).toEqual([create, 'event listen --subscription sub_1 --follow']));
  await vi.waitFor(() => expect(requests.map(({ url }) => url)).toContain(listUrl));
  const listening = requests.length;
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
        url: resource,
        draft: false,
        author: 'thekevinbot',
        head: 'branch-7',
        base: 'main',
        merged: true,
      },
    },
  ]);
  expect(requests.slice(listening).map(({ url }) => url)).not.toContain(listUrl);
});

/** A closed pull request has nothing left to stream, so its subscription is dropped. */
test.skip('It stops listening and deletes the subscription once the pull request closes', async () => {
  const { hub, seen, calls, send } = setup();
  await vi.waitFor(() => expect(calls()).toContain('event listen --subscription sub_1 --follow'));
  send('com.github.pull_request.state.changed.v1');
  await vi.waitFor(() => expect(calls()).toContain('event subscription delete sub_1'));
  await hub.stop();
  expect(seen).toHaveLength(1);
});

/** Subscriptions expire, so gh renews one ahead of time and deletes the old one, with no gap in events. */
test.skip('It renews a subscription before it expires and listens to the new one', async () => {
  const soon = new Date(Date.now() + 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const { hub, calls } = setup({ expiry: [soon] });
  await vi.waitFor(() => expect(calls()).toContain('event listen --subscription sub_2 --follow'));
  await hub.stop();
  expect(calls().filter(call => call === create)).toHaveLength(2);
  expect(calls()).toContain('event subscription delete sub_1');
});

/** Event subscriptions may not be enabled for the account. The poll still covers every change, so that is not an error. */
test.skip('It falls back to polling alone, with no error, when gh cannot subscribe to the pull request', async () => {
  const { hub, errors, calls, requests } = setup({ refuse: true });
  await vi.waitFor(() => expect(calls()).toEqual([create]));
  await vi.waitFor(() => expect(requests.map(({ url }) => url)).toContain(listUrl));
  await hub.stop();
  expect(errors).toEqual([]);
  expect(calls()).toEqual([create]);
});
