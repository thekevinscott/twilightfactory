/**
 * Specs for pull_request_head, the event that carries a pull request's head and base commits and their dates (#1402). The pull-request machine uses them
 * to tell new commits apart from old ones.
 */
import { Webhooks } from '@octokit/webhooks';
import { expect, test, vi } from 'vitest';
import * as gh from '../src/index.js';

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
  labels: [],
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

/** The head and base commit dates tell tf whether a pull request changed since its agent last ran. */
test.skip("an open pull request's head and base commits fire pull_request_head with their dates", async () => {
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

/** A pull request's base.sha may lag its base branch's tip, so the base comes from the branch itself (#1467). */
test.skip("a push to main that leaves an open pull request's base.sha unchanged still fires pull_request_head with the new base date", async () => {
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
