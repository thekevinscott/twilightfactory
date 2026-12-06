import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as gh from 'twilight-gh';
import { expect, test, vi } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const api = `https://api.github.com/repos/${repo}`;
const listen = 'event listen --subscription sub_7 --follow';

// A stand-in for the gh CLI: it subscribes pull request 7 alone, and its listener runs until killed.
const fakeGh = `#!/usr/bin/env bash
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
case "$1 $2 $3" in
  "event subscription create")
    case "$*" in
      *"/pull/7 "*) echo '{"id":"sub_7","expiresAt":"2099-01-01T00:00:00Z"}' ;;
      *) echo "Unprocessable" >&2; exit 1 ;;
    esac ;;
  "event listen "*) exec sleep 600 ;;
esac
`;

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

// Pull requests 7 and 8 are open. gh streams 7's events and refuses a subscription to 8 alone.
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-gh-streamed-poll-'));
  const bin = join(dir, 'gh');
  writeFileSync(bin, fakeGh);
  chmodSync(bin, 0o755);
  const calls = () => {
    try {
      return readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    const { pathname } = new URL(url);
    const detail = pathname.match(/\/pulls\/(?<number>\d+)$/)?.groups?.number;
    if (detail) { return json(pullRequest(Number(detail))); }
    if (pathname === `/repos/${repo}/pulls`) { return json([pullRequest(7), pullRequest(8)]); }
    return json({ message: 'Not Found' }, 404);
  };
  const hub = new gh.GH({
    github: gh.client('gho_streamed_poll', { request: { fetch } }),
    repo,
    interval: 50,
    streams: true,
    gh: bin,
    onError: () => undefined,
  });
  hub.on('pull_request.conflicted', () => undefined);
  const reads = (number: number) => requests.filter(url => url === `${api}/pulls/${number}`).length;
  return { hub, calls, reads };
};

test('It stops polling a pull request whose events stream in, and keeps polling one without a stream', async () => {
  const { hub, calls, reads } = setup();
  await vi.waitFor(() => expect(calls()).toContain(listen));
  const settled = reads(8) + 1;
  await vi.waitFor(() => expect(reads(8)).toBeGreaterThanOrEqual(settled));
  const before = { 7: reads(7), 8: reads(8) };
  await vi.waitFor(() => expect(reads(8)).toBeGreaterThanOrEqual(before[8] + 3));
  await hub.stop();
  expect(before[7]).toBeGreaterThanOrEqual(1);
  expect(reads(7)).toBe(before[7]);
});
