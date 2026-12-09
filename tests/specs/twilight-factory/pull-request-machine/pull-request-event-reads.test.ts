/**
 * tf's pull request events read no pull request one by one; the machine reads every open pull request's conflicts
 * itself in one query (#1139).
 */
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type * as gh from 'twilight-gh';
import { pullRequestEvents } from '../../../../packages/twilight-factory/src/pull-request-events.ts';
import { checkout, git } from '../implementors/fakes.ts';

const repo = 'owner/name';

// A stand-in for the gh CLI that refuses every subscription, so only the polls run.
const fakeGh = `#!/usr/bin/env bash
echo "$*" >> "$(dirname "$0")/calls"
echo "Unprocessable" >&2
exit 1
`;

const pullRequest = {
  number: 7,
  node_id: 'PR_node7',
  title: 'Polled',
  body: null,
  html_url: `https://github.com/${repo}/pull/7`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref: 'branch-7', sha: 'sha7' },
  base: { ref: 'main' },
  state: 'open',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  merged: false,
  mergeable_state: 'clean',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const noHub: gh.Subscriptions = { subscribe: () => () => undefined, stop: () => undefined } as unknown as gh.Subscriptions;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// Pull request 7 is open on a checkout of owner/name.
const setup = () => {
  const { cwd } = checkout();
  git(cwd, 'remote', 'set-url', 'origin', `git@github.com:${repo}.git`);
  // The closed pass pulls main; it fails at once instead of reaching GitHub.
  vi.stubEnv('GIT_SSH_COMMAND', 'false');
  vi.stubEnv('GH_TOKEN', 'gho_polled');
  const bin = mkdtempSync(join(tmpdir(), 'tf-pull-request-event-reads-'));
  writeFileSync(join(bin, 'gh'), fakeGh);
  chmodSync(join(bin, 'gh'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
  const calls = () => {
    try {
      return readFileSync(join(bin, 'calls'), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  const requests: { method: string; url: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    requests.push({ method: init.method ?? 'GET', url });
    const { pathname, searchParams } = new URL(url);
    if (pathname === `/repos/${repo}/pulls/7`) {
      return json(pullRequest);
    }
    if (pathname === `/repos/${repo}/pulls`) {
      return json(searchParams.get('state') === 'open' ? [pullRequest] : []);
    }
    if (pathname === `/repos/${repo}/issues`) {
      return json([]);
    }
    return json({ message: 'Not Found' }, 404);
  });
  return { cwd, requests, calls };
};

/**
 * A pull request's REST answer embeds the repository, which every push changes, so its ETag never holds and each such
 * read costs rate limit (#1139).
 */
test('Watching pull request events reads no pull request one by one', async () => {
  const { cwd, requests, calls } = setup();
  const closed = { onNotice: () => undefined, onBuilt: () => undefined };
  const events = await pullRequestEvents(
    cwd,
    () => undefined,
    () => undefined,
    undefined,
    closed,
    { hub: noHub, watch: 60_000, poll: 60_000 },
    () => undefined,
  );
  events.start();
  const lists = () => requests.filter(({ url }) => new URL(url).pathname === `/repos/${repo}/pulls`).length;
  await vi.waitFor(() => {
    expect(calls().some(call => call.startsWith('event subscription create'))).toBe(true);
    expect(lists()).toBeGreaterThanOrEqual(2);
  });
  events.stop();
  expect(requests.filter(({ url }) => new URL(url).pathname === `/repos/${repo}/pulls/7`)).toEqual([]);
});
