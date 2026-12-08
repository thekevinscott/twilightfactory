import { Webhooks } from '@octokit/webhooks';
import { expect, test, vi } from 'vitest';
import * as gh from '../src/index.js';

// #1402: a pull request's head commit, its own tests.yml run and its check runs come as events.

const repo = 'owner/name';
const secret = 'shh';
const repository = { full_name: repo, default_branch: 'main' };

const open = {
  number: 40,
  node_id: 'PR_40',
  title: 'Fix the thing',
  body: null,
  html_url: 'https://github.com/owner/name/pull/40',
  draft: false,
  user: { login: 'someone' },
  head: { ref: 'fix-thing', sha: 'abc' },
  base: { ref: 'main', sha: 'm1' },
  labels: [{ name: 'run-ci' }],
  auto_merge: null,
};

const dates: Record<string, string> = { abc: '2026-12-01T00:00:00Z', m1: '2026-11-30T00:00:00Z', m2: '2026-12-02T00:00:00Z' };

let fakes = 0;
const setup = (tips: Record<string, string> = {}) => {
  const fetch = async (url: string) => {
    const { pathname } = new URL(url);
    const commit = /\/commits\/(?<sha>[^/]+)$/.exec(pathname)?.groups?.sha;
    const branch = /\/git\/ref\/heads\/(?<branch>[^/]+)$/.exec(pathname)?.groups?.branch;
    let body: unknown = {};
    if (pathname.endsWith('/pulls')) {
      body = [open];
    }
    if (branch !== undefined && tips[branch] !== undefined) {
      body = { ref: `refs/heads/${branch}`, object: { sha: tips[branch] } };
    }
    if (pathname.endsWith('/runs')) {
      body = { total_count: 0, workflow_runs: [] };
    }
    if (pathname.endsWith('/check-runs')) {
      body = { total_count: 0, check_runs: [] };
    }
    if (commit !== undefined) {
      body = { sha: commit, commit: { committer: { date: dates[commit] } } };
    }
    return Response.json(body);
  };
  fakes += 1;
  const hub = new gh.GH({ github: gh.client(`token-heads-${fakes}`, { request: { fetch } }), repo, secret, interval: 3_600_000, onError: () => undefined });
  return { hub };
};

const deliver = async (hub: gh.GH, name: string, body: object) => {
  const payload = JSON.stringify({ ...body, repository });
  await hub.receive({ id: `${name}-${Math.random()}`, name, payload, signature: await new Webhooks({ secret }).sign(payload) });
  await hub.idle();
};

const workflowRun = (extra: object = {}) => ({
  id: 7,
  path: '.github/workflows/tests.yml',
  head_branch: 'fix-thing',
  head_sha: 'abc',
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-01T23:00:00Z',
  display_title: 'Tests (plain)',
  html_url: 'https://github.com/owner/name/actions/runs/7',
  run_started_at: '2026-12-01T23:00:00Z',
  updated_at: '2026-12-02T00:00:00Z',
  pull_requests: [],
  ...extra,
});

test("a tests.yml run on an open pull request's head fires pull_request_run with that pull request", async () => {
  const { hub } = setup();
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request_run', event => void seen.push(event));
  await deliver(hub, 'workflow_run', { action: 'completed', workflow_run: workflowRun() });
  await hub.stop();
  expect(seen).toEqual([
    {
      type: 'pull_request_run.completed',
      via: 'webhook',
      key: '40:7:completed',
      data: {
        number: 40,
        run: {
          id: 7,
          status: 'completed',
          conclusion: 'failure',
          createdAt: '2026-12-01T23:00:00Z',
          headSha: 'abc',
          displayTitle: 'Tests (plain)',
          url: 'https://github.com/owner/name/actions/runs/7',
          startedAt: '2026-12-01T23:00:00Z',
          updatedAt: '2026-12-02T00:00:00Z',
        },
      },
    },
  ]);
});

test('a tests.yml run on main fires no pull_request_run', async () => {
  const { hub } = setup();
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request_run', event => void seen.push(event));
  await deliver(hub, 'workflow_run', { action: 'completed', workflow_run: workflowRun({ head_branch: 'main', head_sha: 'm1' }) });
  await hub.stop();
  expect(seen).toEqual([]);
});

test("a finished check run on an open pull request's head fires pull_request_check", async () => {
  const { hub } = setup();
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request_check', event => void seen.push(event));
  const checkRun = { id: 9, name: 'Main is green', head_sha: 'abc', status: 'completed', conclusion: 'failure', completed_at: '2026-12-02T00:05:00Z' };
  await deliver(hub, 'check_run', { action: 'completed', check_run: checkRun });
  await hub.stop();
  expect(seen).toEqual([
    {
      type: 'pull_request_check.completed',
      via: 'webhook',
      key: '40:9:2026-12-02T00:05:00Z',
      data: { number: 40, headSha: 'abc', check: { id: 9, name: 'Main is green', conclusion: 'failure', completedAt: '2026-12-02T00:05:00Z' } },
    },
  ]);
});

test("an open pull request's head and base commits fire pull_request_head with their dates", async () => {
  const { hub } = setup();
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request_head', event => void seen.push(event));
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  await hub.stop();
  expect(seen[0]).toMatchObject({
    type: 'pull_request_head.pushed',
    key: '40:abc:m1',
    data: { number: 40, headSha: 'abc', committedAt: '2026-12-01T00:00:00Z', base: 'main', baseSha: 'm1', baseCommittedAt: '2026-11-30T00:00:00Z' },
  });
});

// #1467: a pull request's base.sha may lag its base branch's tip, so the base comes from the branch itself.
test("a push to main that leaves an open pull request's base.sha unchanged still fires pull_request_head with the new base date", async () => {
  const tips = { main: 'm1' };
  const { hub } = setup(tips);
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request_head', event => void seen.push(event));
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  tips.main = 'm2';
  await deliver(hub, 'push', { ref: 'refs/heads/main', before: 'm1', after: 'm2', commits: [], head_commit: null });
  await hub.stop();
  expect(seen.at(-1)).toMatchObject({
    type: 'pull_request_head.pushed',
    key: '40:abc:m2',
    data: { number: 40, headSha: 'abc', base: 'main', baseSha: 'm2', baseCommittedAt: '2026-12-02T00:00:00Z' },
  });
});
