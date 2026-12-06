import * as gh from 'twilight-gh';
import { expect, test, vi } from 'vitest';

// #1139: every refresh asked again for each subscription GitHub had refused, one call per open pull request a minute.

const repo = 'thekevinscott/twilightfactory';
const openList = `https://api.github.com/repos/${repo}/pulls?state=open&per_page=100`;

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
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Octokit spaces writes a second apart, so the refreshes span a few seconds.
test('A pull request whose subscription GitHub refused is not asked for again', async () => {
  const requests: { method: string; url: string }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    requests.push({ method, url });
    const { pathname } = new URL(url);
    if (method === 'POST' && pathname === '/event-subscriptions') { return json({ message: 'Unprocessable' }, 422); }
    if (pathname === `/repos/${repo}/pulls`) { return json([pullRequest(8)]); }
    return json({ message: 'Not Found' }, 404);
  };
  const hub = new gh.GH({ github: gh.client('gho_refused_subscription', { request: { fetch } }), repo, interval: 500, streams: true, onError: () => undefined });
  hub.on('pull_request.opened', () => undefined);
  await vi.waitFor(() => expect(requests.filter(({ url }) => url === openList).length).toBeGreaterThanOrEqual(6), { timeout: 10_000 });
  await hub.stop();
  expect(requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
}, 20_000);
