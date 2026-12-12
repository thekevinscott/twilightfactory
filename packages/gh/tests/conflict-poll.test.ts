/**
 * How often gh's poll reads a pull request's detail to check it for conflicts (#1394).
 */
import * as gh from '../src/index.js';
import { expect, test, vi } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const api = `https://api.github.com/repos/${repo}`;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Pull request 7 is open on main. `state` holds its head and main's tip, which a test moves.
const setup = () => {
  const state = { head: 'head1', main: 'main1' };
  const pullRequest = () => ({
    number: 7,
    node_id: 'PR_node7',
    title: 'Pull 7',
    body: null,
    html_url: `https://github.com/${repo}/pull/7`,
    draft: false,
    user: { login: 'thekevinbot' },
    head: { ref: 'branch-7', sha: state.head },
    base: { ref: 'main', sha: 'main0' },
    state: 'open',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    closed_at: null,
    merged_at: null,
    mergeable_state: 'clean',
  });
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    const { pathname } = new URL(url);
    if (pathname === `/repos/${repo}/pulls/7`) {
      return json(pullRequest());
    }
    if (pathname === `/repos/${repo}/pulls`) {
      return json([pullRequest()]);
    }
    if (pathname === `/repos/${repo}/git/ref/heads/main`) {
      return json({ ref: 'refs/heads/main', object: { sha: state.main, type: 'commit' } });
    }
    return json({ message: 'Not Found' }, 404);
  };
  const hub = new gh.GH({ github: gh.client('gho_conflict_poll', { request: { fetch } }), repo, interval: 20, onError: () => undefined });
  hub.on('pull_request.conflicted', () => undefined);
  const reads = () => requests.filter(url => url === `${api}/pulls/7`).length;
  const lists = () => requests.filter(url => url.startsWith(`${api}/pulls?`)).length;
  return { hub, state, reads, lists };
};

/** Reading every open pull request on every poll burned the shared rate limit. A pull request can only start or stop conflicting when its head or main moves, so only then is it read again. */
test.skip('A poll reads a pull request again only once its head or its base has moved', async () => {
  const { hub, state, reads, lists } = setup();
  const polls = async (count: number) => {
    const target = lists() + count;
    await vi.waitFor(() => expect(lists()).toBeGreaterThanOrEqual(target));
  };
  await polls(4);
  const still = reads();
  state.head = 'head2';
  await polls(4);
  const pushed = reads();
  state.main = 'main2';
  await polls(4);
  const based = reads();
  await hub.stop();
  expect([still, pushed, based]).toEqual([1, 2, 3]);
});
