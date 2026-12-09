/** An event for a pull request runs that pull request's machine at once, with no poll in between (#1112). */
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type * as gh from 'twilight-gh';
import { pullRequestEvents } from '../../../../packages/twilight-factory/src/pull-request-events.ts';
import { checkout, git } from '../implementors/fakes.ts';

const repo = 'owner/name';
const api = `https://api.github.com/repos/${repo}`;
const listening = 'event listen --subscription sub_1 --follow';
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

// A stand-in for the gh CLI on PATH: it subscribes as sub_1, and `event listen` prints each line written to events.
const fakeGh = `#!/usr/bin/env bash
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
case "$1 $2 $3" in
  "event subscription create") echo '{"id":"sub_1","expiresAt":"2099-01-01T00:00:00Z"}' ;;
  "event listen "*) exec tail -n +1 -s 0.05 -f "$dir/events" ;;
esac
`;

// Pull request 7 is open on a checkout of owner/name; gh's listener prints what `send` is given.
const setup = () => {
  const { cwd } = checkout();
  git(cwd, 'remote', 'set-url', 'origin', `git@github.com:${repo}.git`);
  // The closed pass pulls main; it fails at once instead of reaching GitHub.
  vi.stubEnv('GIT_SSH_COMMAND', 'false');
  vi.stubEnv('GH_TOKEN', 'gho_stream');
  const bin = mkdtempSync(join(tmpdir(), 'tf-pr-events-'));
  writeFileSync(join(bin, 'gh'), fakeGh);
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(join(bin, 'events'), '');
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  const calls = () => {
    try {
      return readFileSync(join(bin, 'calls'), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  const requests: { method: string; url: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    requests.push({ method, url });
    const { pathname, searchParams } = new URL(url);
    if (pathname === `/repos/${repo}/pulls/7`) {
      return json({ ...pullRequest, state: 'closed', closed_at: closedAt, merged_at: closedAt, merged: true });
    }
    if (pathname === `/repos/${repo}/pulls`) {
      return json(searchParams.get('state') === 'open' ? [pullRequest] : []);
    }
    if (pathname === `/repos/${repo}/issues`) {
      return json([]);
    }
    return json({ message: 'Not Found' }, 404);
  });
  const send = (type: string) => {
    const event = { specversion: '1.0', id: 'evt_1', type, source: pullRequest.html_url, data: { api_url: `${api}/pulls/7` } };
    appendFileSync(join(bin, 'events'), `${JSON.stringify(event)}\n`);
  };
  return { cwd, requests, calls, send };
};

/**
 * A close streamed through gh's listener reaches pull request 7's machine without another read of the list, so tf
 * reacts in seconds, not at the next poll.
 */
test("A streamed close runs that pull request's machine, with no poll in between", async () => {
  const { cwd, requests, calls, send } = setup();
  const ran: unknown[] = [];
  const closed = { onNotice: () => undefined, onBuilt: () => undefined };
  const events = await pullRequestEvents(
    cwd,
    () => undefined,
    () => undefined,
    undefined,
    closed,
    { hub: noHub, watch: 60_000, poll: 60_000 },
    number => {
      ran.push(number);
    },
  );
  events.start();
  // Reads of every pull request, the list a poll finds a close in. A merged close also reads the open list, to check
  // the others for conflicts; that is a reaction to the event, not a poll.
  const lists = () =>
    requests.filter(({ url }) => {
      const { pathname, searchParams } = new URL(url);
      return pathname === `/repos/${repo}/pulls` && searchParams.get('state') === 'all';
    }).length;
  // The closed pass and GH's first poll each read the list once at the start.
  await vi.waitFor(() => {
    expect(calls()).toContain(listening);
    expect(lists()).toBeGreaterThanOrEqual(2);
  });
  const connected = lists();
  send('com.github.pull_request.state.changed.v1');
  await vi.waitFor(() => expect(ran.length).toBeGreaterThan(0));
  events.stop();
  expect(ran).toEqual([7]);
  expect(lists()).toBe(connected);
});
