import { Webhooks } from '@octokit/webhooks';
import { expect, vi } from 'vitest';
import * as gh from '../src/index.js';

export const repo = 'owner/name';
export const secret = 'shh';
export const longAgo = '2020-01-01T00:00:00Z';
export const listUrl = 'https://api.github.com/repos/owner/name/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1';

export interface Pull {
  number: number;
  node_id: string;
  title: string;
  body: string | null;
  html_url: string;
  draft: boolean;
  user: { login: string };
  head: { ref: string };
  base: { ref: string };
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  merged_at: string | null;
}

export const pull = (number: number, extra: Partial<Pull> = {}): Pull => ({
  number,
  node_id: `PR_${number}`,
  title: `title ${number}`,
  body: null,
  html_url: `https://github.com/owner/name/pull/${number}`,
  draft: false,
  user: { login: 'someone' },
  head: { ref: `branch-${number}` },
  base: { ref: 'main' },
  created_at: longAgo,
  updated_at: longAgo,
  closed_at: null,
  merged_at: null,
  ...extra,
});

export const data = (pr: Pull) => ({
  number: pr.number,
  nodeId: pr.node_id,
  title: pr.title,
  url: pr.html_url,
  draft: pr.draft,
  author: pr.user.login,
  head: pr.head.ref,
  base: pr.base.ref,
});

export const now = () => new Date().toISOString();

// The pool remembers answers per token and URL, and each fake's etags start over; a token of its own keeps one
// test's answers from standing in for another's.
let fakes = 0;

// Answers the pull request list with `state.pulls`, and with 304 when the client sends back the etag of unchanged data.
const fakeGitHub = () => {
  const state = { pulls: [] as Pull[] };
  const requests: { url: string; ifNoneMatch: string | null }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const ifNoneMatch = new Headers(init.headers).get('if-none-match');
    requests.push({ url, ifNoneMatch });
    const page = Number(new URL(url).searchParams.get('page') ?? 1);
    const body = JSON.stringify(page === 1 ? state.pulls : []);
    // biome-ignore lint/suspicious/noBitwiseOperators: `| 0` keeps the hash a 32-bit int; Math.trunc would not wrap
    // biome-ignore lint/nursery/useMathTrunc: same line, same reason
    const etag = `"${body.length}-${page}-${[...body].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) | 0, 0)}"`;
    if (ifNoneMatch === etag) {
      return new Response(null, { status: 304, headers: { etag } });
    }
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json', etag } });
  };
  fakes += 1;
  return { github: gh.client(`token-${fakes}`, { request: { fetch } }), state, requests };
};

export const setup = (options: Partial<gh.GHOptions> = {}) => {
  const fake = fakeGitHub();
  const hub = new gh.GH({ github: fake.github, repo, secret, interval: 5, ...options });
  // Resolves once `count` more polls have read the list and been handled.
  const polls = async (count = 1) => {
    const before = fake.requests.length;
    // biome-ignore lint/suspicious/noMisplacedAssertion: a helper that only runs inside tests
    await vi.waitFor(() => expect(fake.requests.length).toBeGreaterThanOrEqual(before + count));
    await hub.idle();
  };
  return { hub, state: fake.state, requests: fake.requests, polls };
};

export const delivery = async (action: string, pr: Pull, id = `${action}-${pr.number}-${Math.random()}`) => {
  const payload = JSON.stringify({ action, number: pr.number, pull_request: { ...pr, merged: pr.merged_at !== null } });
  return { id, name: 'pull_request', payload, signature: await new Webhooks({ secret }).sign(payload) };
};
