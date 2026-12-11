import { createHash } from 'node:crypto';
import type { Octokit } from '@octokit/rest';
import { expect, vi } from 'vitest';
import * as gh from '../src/index.js';

export const repo = 'owner/name';
export const longAgo = '2020-01-01T00:00:00Z';
export const now = () => new Date().toISOString();

export interface FakeIssue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  labels: { name: string }[];
  user: { login: string };
  html_url: string;
  comments: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  pull_request?: { url: string };
  issue_dependencies_summary?: { blocked_by: number; total_blocked_by: number; blocking: number; total_blocking: number };
}

export interface FakeComment {
  databaseId: number;
  body: string;
  url: string;
  createdAt: string;
  author: { login: string };
}

export interface FakeRun {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  head_sha: string;
  display_title: string;
  html_url: string;
}

export const issue = (number: number, extra: Partial<FakeIssue> = {}): FakeIssue => ({
  number,
  title: `title ${number}`,
  body: null,
  state: 'open',
  labels: [],
  user: { login: 'someone' },
  html_url: `https://github.com/${repo}/issues/${number}`,
  comments: 0,
  created_at: longAgo,
  updated_at: longAgo,
  closed_at: null,
  ...extra,
});

export const run = (id: number, extra: Partial<FakeRun> = {}): FakeRun => ({
  id,
  status: 'completed',
  conclusion: 'success',
  created_at: longAgo,
  head_sha: 'abcdef0123',
  display_title: 'Tests (plain)',
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
  ...extra,
});

export interface FakeState {
  issues: FakeIssue[];
  comments: Map<number, FakeComment[]>;
  // Each epic's sub-issue numbers, in order.
  subIssues: Map<number, number[]>;
  runs: FakeRun[];
  head: string;
  // Issue numbers deleted from the repo: reading one answers 410.
  gone: Set<number>;
  // The issues each issue's blocked-by links name, open or closed.
  blockers: Map<number, number[]>;
  // Seconds, sent as X-Poll-Interval when set.
  pollInterval?: number;
  // Open blockers the list since a time reports for an issue, where it lags the open list (#2167).
  sinceBlockedBy?: Map<number, number>;
}

export interface Request {
  method: string;
  url: string;
  status: number;
}

const api = `https://api.github.com/repos/${repo}`;

// The pool remembers answers per token; a token per fake keeps one test's answers from standing in for another's.
let fakes = 0;

// A whole repo behind one fetch: issues (pull requests among them, as GitHub lists them), comments and sub-issues by GraphQL, pull
// requests, tests.yml runs and HEAD. Answers 304 to an etag that still matches, as GitHub does.
export const fakeRepo = (): { github: Octokit; state: FakeState; requests: Request[] } => {
  const state: FakeState = { issues: [], comments: new Map(), subIssues: new Map(), runs: [], head: 'abcdef0123', gone: new Set(), blockers: new Map() };
  const requests: Request[] = [];

  const issues = (params: URLSearchParams) => {
    const wanted = params.get('state') ?? 'open';
    const label = params.get('labels');
    const since = params.get('since');
    const asc = params.get('direction') === 'asc';
    const perPage = Number(params.get('per_page') ?? 30);
    const page = Number(params.get('page') ?? 1);
    return state.issues
      .filter(item => wanted === 'all' || item.state === wanted)
      .filter(item => label === null || item.labels.some(({ name }) => name === label))
      .filter(item => since === null || Date.parse(item.updated_at) >= Date.parse(since))
      .toSorted((a, b) => (asc ? 1 : -1) * (Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.number - b.number))
      .slice((page - 1) * perPage, page * perPage)
      .map(item => (since === null ? item : lagging(item)))
      .map(withSummary);
  };

  const lagging = (item: FakeIssue): FakeIssue => {
    const blockedBy = state.sinceBlockedBy?.get(item.number);
    return blockedBy === undefined
      ? item
      : { ...item, issue_dependencies_summary: { blocked_by: blockedBy, total_blocked_by: blockedBy, blocking: 0, total_blocking: 0 } };
  };

  const withSummary = (item: FakeIssue) => ({ ...item, sub_issues_summary: summary(item.number) });

  const byNumber = (number: number) => state.issues.find(item => item.number === number);

  const summary = (number: number) => {
    const subs = (state.subIssues.get(number) ?? []).map(byNumber);
    return { total: subs.length, completed: subs.filter(sub => sub?.state === 'closed').length };
  };

  const subNodes = (number: number) => ({
    nodes: (state.subIssues.get(number) ?? []).map(sub => ({
      number: sub,
      state: byNumber(sub)?.state === 'closed' ? 'CLOSED' : 'OPEN',
      updatedAt: byNumber(sub)?.updated_at ?? longAgo,
    })),
  });

  const parentOf = (number: number) => [...state.subIssues].find(([, subs]) => subs.includes(number))?.[0];

  const pull = (item: FakeIssue) => ({
    number: item.number,
    node_id: `PR_${item.number}`,
    title: item.title,
    body: item.body,
    html_url: item.html_url,
    draft: false,
    user: item.user,
    head: { ref: `branch-${item.number}`, sha: 'feed' },
    base: { ref: 'main' },
    created_at: item.created_at,
    updated_at: item.updated_at,
    closed_at: item.closed_at,
    merged_at: null,
    mergeable_state: 'clean',
  });

  // Answers `i<number>: issueOrPullRequest(number: <number>) { ... comments(last: <count>) ... }` aliases.
  const graphql = (query: string) => {
    const repository: Record<string, unknown> = {};
    if (query.includes('OpenPullRequestCloses')) {
      const open = state.issues.filter(item => item.pull_request && item.state === 'open');
      repository.pullRequests = { nodes: open.map(({ number }) => ({ number, closingIssuesReferences: { nodes: [] } })) };
    }
    for (const { groups } of query.matchAll(/i(?<number>\d+): issueOrPullRequest\(number: \d+\)[\s\S]*?comments\(last: (?<last>\d+)\)/g)) {
      const number = Number(groups?.number);
      repository[`i${number}`] = { comments: { nodes: (state.comments.get(number) ?? []).slice(-Number(groups?.last)) } };
    }
    for (const { groups } of query.matchAll(/s(?<number>\d+): issue\(number: \d+\)/g)) {
      const number = Number(groups?.number);
      const parent = parentOf(number);
      repository[`s${number}`] = {
        updatedAt: byNumber(number)?.updated_at ?? longAgo,
        subIssues: subNodes(number),
        parent: parent === undefined ? null : { number: parent, subIssues: subNodes(parent) },
      };
    }
    for (const { groups } of query.matchAll(/b(?<number>\d+): issue\(number: \d+\)/g)) {
      const number = Number(groups?.number);
      const nodes = (state.blockers.get(number) ?? []).map(blocker => ({ number: blocker, state: byNumber(blocker)?.state === 'closed' ? 'CLOSED' : 'OPEN' }));
      repository[`b${number}`] = { blockedBy: { nodes } };
    }
    return { data: { repository } };
  };

  const pulls = (params: URLSearchParams) => {
    const wanted = params.get('state') ?? 'open';
    const listed = state.issues.filter(item => item.pull_request && (wanted === 'all' || item.state === wanted));
    return params.get('page') === '2' ? [] : listed.map(pull);
  };

  // One issue or one pull request by number.
  const one = (path: string) => {
    const { kind, number } = /^\/(?<kind>issues|pulls)\/(?<number>\d+)$/.exec(path)?.groups ?? {};
    if (kind === undefined) {
      return;
    }
    const item = byNumber(Number(number)) ?? issue(0);
    return kind === 'pulls' ? pull(item) : withSummary(item);
  };

  const answer = (method: string, url: string, body: string | undefined): unknown => {
    if (url.endsWith('/graphql')) {
      return graphql((JSON.parse(body ?? '{}') as { query: string }).query);
    }
    const { pathname, searchParams } = new URL(url);
    const path = `https://api.github.com${pathname}`.slice(api.length);
    if (path === '/issues') {
      return issues(searchParams);
    }
    if (path === '/pulls') {
      return pulls(searchParams);
    }
    const single = one(path);
    if (single !== undefined) {
      return single;
    }
    if (path === `/actions/workflows/${gh.WORKFLOW}/runs`) {
      return { total_count: state.runs.length, workflow_runs: state.runs };
    }
    if (path === '/commits/HEAD') {
      return { sha: state.head };
    }
    throw new Error(`fake repo has no ${method} ${url}`);
  };

  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    const deleted = /\/issues\/(?<number>\d+)$/.exec(new URL(url).pathname)?.groups?.number;
    if (deleted !== undefined && state.gone.has(Number(deleted))) {
      requests.push({ method, url, status: 410 });
      return new Response(JSON.stringify({ message: 'This issue was deleted' }), { status: 410, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.stringify(answer(method, url, init.body as string | undefined));
    const etag = `"${createHash('sha1').update(body).digest('hex')}"`;
    const headers: Record<string, string> = { 'content-type': 'application/json', etag };
    if (state.pollInterval !== undefined) {
      headers['x-poll-interval'] = String(state.pollInterval);
    }
    const status = method === 'GET' && new Headers(init.headers).get('if-none-match') === etag ? 304 : 200;
    requests.push({ method, url, status });
    return new Response(status === 304 ? null : body, { status, headers });
  };

  fakes += 1;
  return { github: gh.client(`fake-repo-${fakes}`, { request: { fetch } }), state, requests };
};

export interface Setup {
  hub: gh.GH;
  state: FakeState;
  requests: Request[];
  requested: (count?: number) => Promise<void>;
}

export const setup = (options: Partial<gh.GHOptions> = {}): Setup => {
  const fake = fakeRepo();
  const hub = new gh.GH({ github: fake.github, repo, interval: 5, ...options });
  // Resolves once `count` more requests have gone out and what they found has been handled.
  const requested = async (count = 1) => {
    const before = fake.requests.length;
    // A poll's GraphQL query waits out the second the client leaves between queries.
    // biome-ignore lint/suspicious/noMisplacedAssertion: a helper that only runs inside tests
    await vi.waitFor(() => expect(fake.requests.length).toBeGreaterThanOrEqual(before + count), { timeout: 5000 });
    await hub.idle();
  };
  return { hub, state: fake.state, requests: fake.requests, requested };
};
